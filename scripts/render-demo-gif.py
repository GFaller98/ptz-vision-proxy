"""Renders docs/how-it-works.gif from a real run of the app's calibration + alignment code on the simulator.

Nothing is faked: the camera poses come from the simulated PTZ (imprecise preset recall, noisy motors, gear
slack, upside-down mount), the offsets and landmark positions come from the app's own matcher, and the moves
are the ones the app's correction loop sent. Only the in-between frames of each move are interpolated.

Needs Pillow and the TrueType fonts in FONT_DIR (Segoe UI by default, as on Windows). From the project folder:

    docker build --target dev -t ptz-vision-proxy:dev .
    docker run --rm -v "$PWD:/app" -v "C:/Windows/Fonts:/fonts:ro" -w /app -e PYTHONPATH=/app \
      -e MASTER_ENCRYPTION_KEY=w65yJzNL5zOZ8wqX6EGIl8lqFesKLlMs5I5H34gPlhM= -e ADMIN_PASSWORD=render-only-pass \
      -e ADMIN_SESSION_SECRET=render-only-session-secret -e DATABASE_URL=sqlite:////tmp/t.db \
      ptz-vision-proxy:dev sh -c "pip install -q pillow && python scripts/render-demo-gif.py docs/how-it-works.gif 24"

(The key and passwords above are throwaway values: the script never starts the web app.)
`python scripts/render-demo-gif.py scan` lists, per seed, how far the preset recall misses and how alignment ends.
"""

import asyncio
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.camera.drivers.simulation.client import SimulatorCameraClient
from app.control import motion, settle
from app.control.aligner import AlignTarget, RefData, align, match_best
from app.control.calibration import calibrate
from app.control.jobs import Job
from app.vision import landmarks as lm
from app.vision.imaging import structure
from app.vision.lighting import describe
from app.vision.matcher import LandmarkBox

OUT = sys.argv[1]
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 4
COLORS = 128
W, H = 720, 405          # picture size in the GIF
BAR = 70                 # caption bar height
SCALE = W / 1280
TOLERANCE = 4.0
FONT_DIR = os.environ.get("FONT_DIR", "/fonts")
FONT = f"{FONT_DIR}/segoeui.ttf"
FONT_B = f"{FONT_DIR}/segoeuib.ttf"
f_text = ImageFont.truetype(FONT, 19)
f_bold = ImageFont.truetype(FONT_B, 19)
f_small = ImageFont.truetype(FONT, 14)
f_big = ImageFont.truetype(FONT_B, 30)
f_badge = ImageFont.truetype(FONT_B, 15)

BG, PANEL, LINE, TEXT, MUTED = (15, 20, 28), (22, 29, 40), (42, 54, 70), (230, 236, 244), (147, 162, 182)
GREEN, YELLOW, RED, BLUE = (60, 207, 122), (242, 193, 78), (255, 107, 107), (76, 141, 255)

settle.POLL_INTERVAL = 0.0
motion.COMPOSITE_PAUSE = 0.0


def tone(err: float) -> tuple[int, int, int]:
    return GREEN if err <= TOLERANCE else YELLOW if err <= TOLERANCE * 3 else RED


async def record():
    SimulatorCameraClient.reset("gif", seed=SEED, inverted=True, preset_error=0.03)
    client = SimulatorCameraClient("gif")
    s = client.state
    # The saved view of preset "Front" and its landmarks, as the set-up page would make them.
    _, pan, tilt = s.presets["1"]
    s.pose = [pan, tilt]
    image, second = client.render(), client.render()
    st = structure(image)
    picks = lm.suggest(st, 3, s_stable=structure(second))
    boxes = [LandmarkBox(str(i), c.x, c.y, c.w, c.h) for i, c in enumerate(picks)]
    ref = RefData("master", "Daylight", image, st, np.zeros(2), describe(image), True)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="gif", kind="calibrate"))
    target = AlignTarget(camera_id="gif", preset_id="p1", preset_token="1", preset_name="Front", refs=[ref],
                         landmarks=boxes, ignore_cells=[0, 1, 2, 3], calibration=cal, tolerance_px=TOLERANCE,
                         settle_min=0.0, settle_timeout=2.0)

    # Start at another preset, then let the app do exactly what it does when Frigate calls "Front".
    _, side_pan, side_tilt = s.presets["2"]
    s.pose = [side_pan * 0.55, side_tilt * 0.55]
    events = [("start", list(s.pose), list(s.pose))]
    goto, rel = client.goto_preset, client.relative_move

    async def goto_rec(token):
        before = list(s.pose)
        await goto(token)
        events.append(("goto", before, list(s.pose)))

    async def rel_rec(p, t):
        before = list(s.pose)
        await rel(p, t)
        if before != s.pose:
            events.append(("move", before, list(s.pose)))

    client.goto_preset, client.relative_move = goto_rec, rel_rec
    outcome = await align(client, target, Job(camera_id="gif", kind="align"))
    return client, target, boxes, events, outcome


def small(frame):
    return cv2.GaussianBlur(cv2.resize(frame, (W, H), interpolation=cv2.INTER_AREA), (0, 0), 0.7)


def render_at(client, pose):
    client.state.pose = list(pose)
    return small(client.render())


def measure(target, frame_full):
    match, _ = match_best(target, frame_full)
    return match


def to_pil(bgr):
    return Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))


def dashed_rect(d, box, color, dash=7):
    x1, y1, x2, y2 = box
    for x in range(int(x1), int(x2), dash * 2):
        d.line([(x, y1), (min(x + dash, x2), y1)], fill=color, width=2)
        d.line([(x, y2), (min(x + dash, x2), y2)], fill=color, width=2)
    for y in range(int(y1), int(y2), dash * 2):
        d.line([(x1, y), (x1, min(y + dash, y2))], fill=color, width=2)
        d.line([(x2, y), (x2, min(y + dash, y2))], fill=color, width=2)


def arrow(d, a, b, color):
    d.line([a, b], fill=color, width=3)
    ang = np.arctan2(b[1] - a[1], b[0] - a[0])
    for s in (-0.45, 0.45):
        d.line([b, (b[0] - 11 * np.cos(ang + s), b[1] - 11 * np.sin(ang + s))], fill=color, width=3)


def compose(picture, step, title, detail, err=None, match=None, boxes=(), show_target=False):
    img = Image.new("RGB", (W, H + BAR), BG)
    img.paste(picture, (0, 0))
    d = ImageDraw.Draw(img)
    color = tone(err) if err is not None else BLUE
    if show_target:
        for b in boxes:  # where the landmarks are in the saved view
            dashed_rect(d, (b.x * W, b.y * H, (b.x + b.w) * W, (b.y + b.h) * H), (255, 255, 255))
    if match is not None:
        hits = {h.id: h for h in match.measurement.hits}
        for b in boxes:
            h = hits.get(b.id)
            dx, dy = (h.dx, h.dy) if h and h.ok else (match.d[0], match.d[1])
            x, y = b.x * W + dx * SCALE, b.y * H + dy * SCALE
            d.rectangle((x, y, x + b.w * W, y + b.h * H), outline=color, width=3)
            if err is not None and err > TOLERANCE and np.hypot(dx, dy) * SCALE > 6:
                arrow(d, (x + b.w * W / 2, y + b.h * H / 2), (b.x * W + b.w * W / 2, b.y * H + b.h * H / 2), color)
    # caption bar, with the measured offset on the right
    d.rectangle((0, H, W, H + BAR), fill=PANEL)
    d.line((0, H, W, H), fill=LINE, width=1)
    if err is not None:
        label = f"{err:.1f} px"
        state = "on target" if err <= TOLERANCE else "off target"
        tw = d.textlength(label, font=f_big)
        d.line((W - tw - 40, H + 14, W - tw - 40, H + BAR - 14), fill=LINE, width=1)
        d.text((W - tw - 18, H + 6), label, font=f_big, fill=color)
        d.text((W - tw - 18, H + 44), state, font=f_small, fill=MUTED)
    x = 16
    if step:
        bw = d.textlength(step, font=f_badge) + 20
        d.rounded_rectangle((x, H + 22, x + bw, H + 48), 13, fill=color)
        d.text((x + 10, H + 25), step, font=f_badge, fill=(11, 16, 23))
        x += bw + 12
    d.text((x, H + 10), title, font=f_bold, fill=TEXT)
    d.text((x, H + 38), detail, font=f_small, fill=MUTED)
    return img


def ease(t):
    return t * t * (3 - 2 * t)


async def scan():
    for seed in range(1, 41):
        global SEED
        SEED = seed
        client, target, boxes, events, outcome = await record()
        goto = next(e for e in events if e[0] == "goto")
        client.state.pose = goto[2]
        m = measure(target, client.render())
        print(seed, round(float(np.hypot(*m.d)), 1) if m else None, outcome.status, len([e for e in events if e[0] == "move"]),
              outcome.message, flush=True)


async def main():
    client, target, boxes, events, outcome = await record()
    print("outcome", outcome.status, outcome.message, "events", [(e[0]) for e in events])
    frames, durations = [], []

    def add(img, ms):
        frames.append(img)
        durations.append(ms)

    def err_px(match):
        return float(np.hypot(*match.d)) if match is not None else None

    start = events[0][2]
    add(compose(to_pil(render_at(client, start)), "1", "Frigate calls preset “Front”",
                "The proxy passes the request to the camera unchanged."), 1600)
    goto = next(e for e in events if e[0] == "goto")
    for i in range(1, 15):  # the camera swings to the preset
        t = ease(i / 14)
        pose = [goto[1][k] + (goto[2][k] - goto[1][k]) * t for k in (0, 1)]
        add(compose(to_pil(render_at(client, pose)), "1", "Frigate calls preset “Front”",
                    "The camera moves to its stored preset position…"), 70)
    full = None
    client.state.pose = goto[2]
    full = client.render()
    match = measure(target, full)
    first_err = err_px(match)
    pic = to_pil(small(full))
    add(compose(pic, "2", f"…but it stops {first_err:.0f} px off the saved view",
                "Cheap PTZ motors never land on exactly the same spot twice.", boxes=boxes, show_target=True), 2200)
    add(compose(pic, "2", "Machine vision finds the landmarks",
                "Live picture matched to the saved view (dashed: where they belong).",
                err=first_err, match=match, boxes=boxes, show_target=True), 2600)

    moves = [e for e in events if e[0] == "move"]
    for n, (_, before, after) in enumerate(moves, 1):
        caption = f"Correction {n} of {len(moves)}"
        for i in range(1, 9):
            t = ease(i / 8)
            pose = [before[k] + (after[k] - before[k]) * t for k in (0, 1)]
            add(compose(to_pil(render_at(client, pose)), "3", caption,
                        "A small move, sized by this camera's own calibration.",
                        boxes=boxes, show_target=True), 80)
        client.state.pose = after
        full = client.render()
        match = measure(target, full)
        err = err_px(match)
        pic = to_pil(small(full))
        last = n == len(moves)
        if last and err is not None and err <= TOLERANCE:
            add(compose(pic, "4", f"On target: {err:.1f} px from the saved view",
                        f"Done in {len(moves)} correction{'s' if len(moves) != 1 else ''}. "
                        "The same works under lamps and in infrared.",
                        err=err, match=match, boxes=boxes, show_target=True), 4200)
        else:
            add(compose(pic, "3", f"{caption}: now {err:.1f} px off",
                        "Measured again after every move.",
                        err=err, match=match, boxes=boxes, show_target=True), 1500)

    # One global palette keeps colours stable between frames and the file small.
    palette_src = Image.new("RGB", (W, (H + BAR) * 3))
    for i, f in enumerate([frames[0], frames[len(frames) // 2], frames[-1]]):
        palette_src.paste(f, (0, i * (H + BAR)))
    sample = palette_src.quantize(colors=COLORS - 12, method=Image.Quantize.MEDIANCUT).getpalette()[: (COLORS - 12) * 3]
    ui = [c for rgb in (BG, PANEL, LINE, TEXT, MUTED, GREEN, YELLOW, RED, BLUE, (11, 16, 23), (255, 255, 255), (0, 0, 0)) for c in rgb]
    palette = Image.new("P", (1, 1))
    palette.putpalette(sample + ui)
    quantized = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in frames]
    quantized[0].save(OUT, save_all=True, append_images=quantized[1:], duration=durations, loop=0, optimize=True,
                      disposal=1)
    print("frames", len(frames), "seconds", sum(durations) / 1000)


asyncio.run(scan() if OUT == 'scan' else main())
