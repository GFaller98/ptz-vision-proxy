"""A physically honest PTZ simulator.

It reproduces what makes real cameras hard:
  * correct image physics: panning right moves the scene LEFT in the image (upright mount);
    an upside-down mount inverts both axes,
  * imprecise motors: every move has random size error, a minimum step and gear backlash,
  * presets that land somewhere slightly different each time,
  * a timestamp overlay that is fixed to the screen,
  * three lighting modes (daylight, night with lamps, night infrared),
  * a fence with repeating bars that can fool naive matching,
  * optionally: end stops inside the world (pan_limits, tilt_limits) and a picture delay that varies
    from move to move (delay_jitter, delay_script), like a re-encoding restream.
"""

import asyncio
import datetime as dt
import math
import time
from dataclasses import dataclass, field

import cv2
import numpy as np

from app.camera.base import CameraPresetInfo, Capabilities, MoveTooSmall

WORLD_W, WORLD_H = 3600, 1800
VIEW_W, VIEW_H = 1280, 720


@dataclass
class SimState:
    seed: int = 7
    inverted: bool = True  # upside-down mount (both axes inverted), like a ceiling-mounted Tapo
    px_per_unit: float = 1400.0  # image pixels per ONVIF unit (Tapo ≈ 2100 px/unit at 1920 wide)
    move_noise: float = 0.10  # relative random error of each move
    min_step: float = 0.002  # moves smaller than this do nothing
    backlash: float = 0.004  # gear slack (units): after a reversal this much motor travel moves nothing
    tilt_backlash: float = -1.0  # tilt's own slack (<0 = same as pan); a real Tapo's tilt has ~0.065
    tilt_px_per_unit: float = 0.0  # tilt's own scale (0 = same as pan); Tapo tilt moves ~half as far per unit
    refuse_below: float = 0.0  # moves whose largest part is this or less are refused, like a Tapo (0.01); 0 = accept all
    preset_error: float = 0.03  # max units a preset recall misses by
    continuous_speed: float = 0.15  # units per second at velocity 1.0
    lighting: str = "day"
    picture_delay: float = 0.0  # seconds before a move shows in the pictures, like a restream; 0 = at once
    delay_jitter: float = 0.0  # up to this many seconds added at random to picture_delay, per move
    delay_script: list[float] = field(default_factory=list)  # per-move picture delays, used in turn (overrides the two above)
    pan_limits: tuple[float, float] | None = None  # end stops (units); None = only the edge of the world
    tilt_limits: tuple[float, float] | None = None
    shown: list[tuple[float, list[float]]] = field(default_factory=list)  # (shows from, pose) history for the delay
    pose: list[float] = field(default_factory=lambda: [0.0, 0.0])
    play: list[float] = field(default_factory=lambda: [0.0, 0.0])  # motor position inside the gear slack, 0..slack
    presets: dict[str, tuple[str, float, float]] = field(
        default_factory=lambda: {"1": ("Front", 0.0, 0.0), "2": ("Side", 0.3, -0.04), "3": ("Garage", -0.32, 0.03)}
    )
    moves: list[tuple] = field(default_factory=list)
    delayed_moves: int = 0
    continuous: tuple[float, float, float] | None = None  # (vx, vy, started_at)
    rng: np.random.Generator | None = None

    def ppu(self, axis: int) -> float:
        return self.tilt_px_per_unit if axis == 1 and self.tilt_px_per_unit > 0 else self.px_per_unit

    def slack(self, axis: int) -> float:
        return self.tilt_backlash if axis == 1 and self.tilt_backlash >= 0 else self.backlash

    def through_slack(self, axis: int, motor: float) -> float:
        """Output movement for this much motor travel: travel inside the slack moves nothing (and adds up)."""
        slack = self.slack(axis)
        if motor > 0:
            taken = min(motor, slack - self.play[axis])
            self.play[axis] += taken
            return motor - taken
        taken = min(-motor, self.play[axis])
        self.play[axis] -= taken
        return motor + taken

    @property
    def delayed(self) -> bool:
        return self.picture_delay > 0 or self.delay_jitter > 0 or bool(self.delay_script)

    def next_delay(self) -> float:
        if self.delay_script:
            delay = self.delay_script[self.delayed_moves % len(self.delay_script)]
        else:
            delay = self.picture_delay + (self.random().uniform(0, self.delay_jitter) if self.delay_jitter > 0 else 0.0)
        self.delayed_moves += 1
        return float(delay)

    def random(self) -> np.random.Generator:
        if self.rng is None:
            self.rng = np.random.default_rng(self.seed)
        return self.rng


class SimulatorCameraClient:
    _states: dict[str, SimState] = {}
    _worlds: dict[int, np.ndarray] = {}

    def __init__(self, camera_id: str) -> None:
        self.camera_id = camera_id
        self.min_command = 0.0
        self.motion_latency = 0.0  # the simulator moves instantly; real cameras react after ~1–2 s
        self.settled_sharpness: float | None = None

    @classmethod
    def state_for(cls, camera_id: str) -> SimState:
        return cls._states.setdefault(camera_id, SimState())

    @classmethod
    def reset(cls, camera_id: str, **overrides) -> SimState:
        cls._states[camera_id] = SimState(**overrides)
        return cls._states[camera_id]

    @property
    def state(self) -> SimState:
        return self.state_for(self.camera_id)

    # -- PTZ ----------------------------------------------------------------------------------
    async def discover(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]:
        presets = [CameraPresetInfo(token, name) for token, (name, _, _) in self.state.presets.items()]
        return "sim_profile", Capabilities(relative_move=True, continuous_move=True, status=True), presets

    async def goto_preset(self, token: str) -> None:
        s = self.state
        if token not in s.presets:
            raise ValueError(f"unknown preset {token}")
        _, pan, tilt = s.presets[token]
        rng = s.random()
        error = rng.uniform(-s.preset_error, s.preset_error, 2)
        before = list(s.pose)
        s.pose = self._clamp([pan + error[0], tilt + error[1] * 0.5])
        self._moved(before)
        s.play = [float(rng.choice([0.0, s.slack(0)])), float(rng.choice([0.0, s.slack(1)]))]  # approached from either side
        s.moves.append(("preset", token))
        await asyncio.sleep(0)

    async def relative_move(self, pan: float, tilt: float) -> None:
        s = self.state
        if s.refuse_below and max(abs(pan), abs(tilt)) <= s.refuse_below:
            s.moves.append(("refused", pan, tilt))
            raise MoveTooSmall("The camera refused the move as too small (InvalidArgVal)")
        rng = s.random()
        actual = []
        for axis, requested in enumerate((pan, tilt)):
            if abs(requested) < s.min_step:
                actual.append(0.0)
                continue
            actual.append(s.through_slack(axis, requested * (1 + rng.normal(0, s.move_noise))))
        before = list(s.pose)
        s.pose = self._clamp([s.pose[0] + actual[0], s.pose[1] + actual[1]])
        self._moved(before)
        s.moves.append(("relative", pan, tilt))
        await asyncio.sleep(0)

    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None:
        self._finish_continuous()
        self.state.continuous = (pan_velocity, tilt_velocity, time.monotonic())
        self.state.moves.append(("continuous", pan_velocity, tilt_velocity))

    async def stop(self) -> None:
        self._finish_continuous()
        self.state.moves.append(("stop",))

    def _finish_continuous(self) -> None:
        s = self.state
        if not s.continuous:
            return
        vx, vy, started = s.continuous
        # Network/firmware latency makes short taps travel a random distance, like the real camera.
        elapsed = time.monotonic() - started + s.random().uniform(0.05, 0.35)
        travel = [s.through_slack(axis, v * s.continuous_speed * elapsed) if v else 0.0 for axis, v in enumerate((vx, vy))]
        before = list(s.pose)
        s.pose = self._clamp([s.pose[0] + travel[0], s.pose[1] + travel[1]])
        self._moved(before)
        s.continuous = None

    def _moved(self, before: list[float]) -> None:
        """Remember when the pose changed, so the pictures can show it after the picture delay."""
        s = self.state
        if not s.delayed:
            return
        if not s.shown or s.shown[-1][1] != before:
            s.shown = [(-math.inf, before)]  # the pose was set directly: the pictures show it already
        # Pictures arrive in order: a move never shows before an earlier one, whatever its own delay.
        s.shown.append((max(time.monotonic() + s.next_delay(), s.shown[-1][0]), list(s.pose)))

    def shown_pose(self) -> list[float]:
        """The pose the pictures show now: the real one, or an older one while a move is delayed."""
        s = self.state
        if not s.delayed or not s.shown or s.shown[-1][1] != s.pose:
            return s.pose
        now = time.monotonic()
        index = max(i for i, (at, _) in enumerate(s.shown) if at <= now)
        del s.shown[:index]
        return s.shown[0][1]

    def _clamp(self, pose: list[float]) -> list[float]:
        s = self.state
        clamped = []
        for axis, limits in enumerate((s.pan_limits, s.tilt_limits)):
            edge = ((WORLD_W - VIEW_W) if axis == 0 else (WORLD_H - VIEW_H)) / 2 / s.ppu(axis) - 0.01
            low, high = (max(-edge, limits[0]), min(edge, limits[1])) if limits else (-edge, edge)
            clamped.append(float(np.clip(pose[axis], low, high)))
        return clamped

    # -- images -------------------------------------------------------------------------------
    async def snapshot(self) -> np.ndarray:
        return await asyncio.to_thread(self.render)

    def render(self) -> np.ndarray:
        s = self.state
        world = self._world(s.seed)
        sign = -1 if s.inverted else 1
        # Upright: pan right => view moves right over the world => content moves left in the image.
        # ONVIF tilt up => view moves up over the world => content moves down in the image.
        pose = self.shown_pose()
        center_x = WORLD_W / 2 + sign * pose[0] * s.ppu(0)
        center_y = WORLD_H / 2 - sign * pose[1] * s.ppu(1)
        matrix = np.float32([[1, 0, -(center_x - VIEW_W / 2)], [0, 1, -(center_y - VIEW_H / 2)]])
        view = cv2.warpAffine(world, matrix, (VIEW_W, VIEW_H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        _draw_moving_trees(view, s.seed, center_x - VIEW_W / 2, center_y - VIEW_H / 2, s.random())
        view = _apply_lighting(view, s.lighting)
        noise = s.random().normal(0, 2.5, view.shape)
        view = np.clip(view.astype(np.float32) + noise, 0, 255).astype(np.uint8)
        stamp = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        cv2.putText(view, stamp, (12, 34), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2, cv2.LINE_AA)
        return view

    @classmethod
    def _world(cls, seed: int) -> np.ndarray:
        if seed not in cls._worlds:
            cls._worlds[seed] = _build_world(seed)
        return cls._worlds[seed]


def _build_world(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    world = np.zeros((WORLD_H, WORLD_W, 3), np.uint8)
    # Sky, buildings band, lawn.
    world[: WORLD_H // 3] = (190, 170, 140)
    world[WORLD_H // 3 :] = (60, 120, 70)
    grass = rng.normal(0, 14, (WORLD_H, WORLD_W, 1)).astype(np.float32)
    grass[: WORLD_H // 3] = 0  # plain sky
    world = np.clip(world.astype(np.float32) + grass * np.array([0.6, 1.0, 0.6]), 0, 255).astype(np.uint8)
    for _ in range(70):  # buildings / walls with windows
        x, y = int(rng.integers(0, WORLD_W - 200)), int(rng.integers(WORLD_H // 6, WORLD_H // 2))
        w, h = int(rng.integers(80, 320)), int(rng.integers(60, 260))
        color = tuple(int(c) for c in rng.integers(70, 230, 3))
        cv2.rectangle(world, (x, y), (x + w, y + h), color, -1)
        for _ in range(int(rng.integers(1, 6))):
            wx, wy = x + int(rng.integers(5, max(6, w - 30))), y + int(rng.integers(5, max(6, h - 30)))
            cv2.rectangle(world, (wx, wy), (wx + 22, wy + 18), (40, 40, 50), -1)
    for _ in range(60):  # paving stones, posts, pots, signs
        x, y = int(rng.integers(0, WORLD_W)), int(rng.integers(WORLD_H // 2, WORLD_H))
        color = tuple(int(c) for c in rng.integers(30, 220, 3))
        if rng.random() < 0.5:
            cv2.circle(world, (x, y), int(rng.integers(12, 60)), color, -1)
        else:
            cv2.rectangle(world, (x, y), (x + int(rng.integers(20, 120)), y + int(rng.integers(20, 90))), color, -1)
    # Repeating fence: identical bars every 34 px across most of the width.
    top, bottom = int(WORLD_H * 0.42), int(WORLD_H * 0.62)
    cv2.line(world, (0, top), (WORLD_W, top), (25, 25, 25), 6)
    cv2.line(world, (0, bottom), (WORLD_W, bottom), (25, 25, 25), 6)
    for x in range(0, WORLD_W, 34):
        cv2.line(world, (x, top), (x, bottom), (25, 25, 25), 4)
    for x in range(200, WORLD_W, 900):  # gate posts and mailboxes break the repetition
        cv2.rectangle(world, (x, top - 60), (x + 26, bottom + 10), (15, 15, 15), -1)
        cv2.rectangle(world, (x + 60, top + 20), (x + 120, top + 70), (20, 20, 20), -1)
    for i in range(12):
        cv2.putText(world, f"No {100 + i * 7}", (int(rng.integers(0, WORLD_W - 200)), int(rng.integers(300, 900))),
                    cv2.FONT_HERSHEY_SIMPLEX, 1.4, (250, 250, 250), 3)
    return cv2.GaussianBlur(world, (3, 3), 0)


def tree_rects(seed: int) -> list[tuple[int, int, int, int]]:
    """World rectangles of trees whose leaves move with the wind on every frame."""
    rng = np.random.default_rng(seed + 1000)
    return [(int(rng.integers(0, WORLD_W - 260)), int(rng.integers(WORLD_H // 5, WORLD_H // 2)), 220, 240) for _ in range(9)]


def _draw_moving_trees(view: np.ndarray, seed: int, left: float, top: float, rng: np.random.Generator) -> None:
    for tx, ty, tw, th in tree_rects(seed):
        x1, y1 = int(tx - left), int(ty - top)
        if x1 + tw < 0 or y1 + th < 0 or x1 > view.shape[1] or y1 > view.shape[0]:
            continue
        cv2.rectangle(view, (x1 + tw // 2 - 12, y1 + th // 2), (x1 + tw // 2 + 12, y1 + th), (40, 60, 80), -1)
        for _ in range(140):  # leaves are re-drawn at random every frame
            cx, cy = x1 + int(rng.integers(0, tw)), y1 + int(rng.integers(0, th * 2 // 3))
            shade = int(rng.integers(40, 160))
            cv2.circle(view, (cx, cy), int(rng.integers(4, 14)), (shade // 3, shade, shade // 3), -1)


def _apply_lighting(view: np.ndarray, mode: str) -> np.ndarray:
    if mode == "night_ir":
        grey = cv2.cvtColor(view, cv2.COLOR_BGR2GRAY).astype(np.float32)
        grey = np.clip(grey * 0.9 + 35, 0, 255).astype(np.uint8)
        return cv2.cvtColor(grey, cv2.COLOR_GRAY2BGR)
    if mode == "night_color":
        dim = view.astype(np.float32) * np.array([0.35, 0.45, 0.5])  # warm lamp tint (BGR)
        h, w = view.shape[:2]
        yy, xx = np.mgrid[0:h, 0:w]
        glow = np.exp(-(((xx - w * 0.7) ** 2) + ((yy - h * 0.3) ** 2)) / (2 * (w * 0.25) ** 2))[..., None]
        return np.clip(dim * (0.6 + 1.2 * glow), 0, 255).astype(np.uint8)
    return view
