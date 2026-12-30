"""Reads the flashes seen by the lightning mapper (GLM) of GOES-19."""

import io
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import h5py
import numpy as np

from yunque import goes

log = logging.getLogger(__name__)

WINDOW = timedelta(minutes=10)
LATEST = timedelta(minutes=5)
STORED = timedelta(seconds=30)  # after it ends, a file takes up to this long to be there
EVERY = timedelta(seconds=20)  # one file
ENOUGH = 0.9  # of the files: with fewer, a count would look low without being so
SOUTH = -52.0  # farther south the mapper sees little or nothing


def _read(content: bytes) -> np.ndarray:
    """Latitude and longitude of the good flashes inside the map area."""
    try:
        with h5py.File(io.BytesIO(content), "r") as f:
            at = np.column_stack([f["flash_lat"][:], f["flash_lon"][:]]).astype(float)
            good = f["flash_quality_flag"][:] == 0
    except (OSError, KeyError) as error:
        raise goes.SatelliteError(f"cannot read a lightning file: {error}") from error
    inside = (at >= (goes.SOUTH, goes.WEST)).all(axis=1) & (at <= (goes.NORTH, goes.EAST)).all(axis=1)
    return at[good & inside]


def flashes(
    start: datetime, fetch: Callable[[str], bytes] = goes.fetch, window: timedelta = WINDOW
) -> np.ndarray:
    """Latitude and longitude of each flash of the 10 minutes that a scan takes from its `start`, one per row.

    Argentina is scanned in the last 3 of them. With the 10 minutes before the start, the storms had moved on.
    """

    def one(key: str) -> np.ndarray | None:
        try:
            return _read(fetch(f"{goes.BUCKET}/{key}"))
        except goes.SatelliteError as error:
            log.warning("skipping one lightning file: %s", error)
            return None

    keys = goes.product_keys("GLM-L2-LCFA", start, start + window, fetch)
    with ThreadPoolExecutor(8) as pool:
        found = [f for f in pool.map(one, keys) if f is not None]
    files = window // EVERY
    if len(found) < ENOUGH * files:
        raise goes.SatelliteError(f"only {len(found)} of {files} lightning files from {start:%H:%M} UTC")
    return np.concatenate(found)


def latest(now: datetime, fetch: Callable[[str], bytes] = goes.fetch) -> tuple[np.ndarray, datetime]:
    """The flashes of the last 5 minutes that are already stored, and when those minutes ended."""
    end = (now - STORED).replace(second=0, microsecond=0)
    return flashes(end - LATEST, fetch, LATEST), end
