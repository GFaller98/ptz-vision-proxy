"""Old import path for the simulated camera. The code lives in app/camera/drivers/simulation/client.py.

This module re-exports the same objects, so SimulatorCameraClient keeps one shared state per camera.
"""

from app.camera.drivers.simulation.client import (  # noqa: F401
    VIEW_H,
    VIEW_W,
    WORLD_H,
    WORLD_W,
    SimState,
    SimulatorCameraClient,
    tree_rects,
)
