"""Where each storm is going, from its lightning of the last half hour and from the wind that carries it.

It does not depend on which cell is which from one image to the next, so a storm that has just joined another
one, or that has just been born, has a course too. See "Where a storm is going" in the README.
"""

import math
from collections.abc import Callable
from datetime import datetime
from functools import cache

import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates

from yunque import gfs, goes

Motion = tuple[float, float]  # kilometres per hour to the east and to the north

DEGREE_KM = 111.2
ROW, COL = 0.04, 0.05  # degrees: cells of some 4.5 km
SHAPE = (round((goes.NORTH - goes.SOUTH) / ROW), round((goes.EAST - goes.WEST) / COL))
SPREAD = 2  # cells over which each flash counts, some 9 km: the lightning mapper sees no better than that
AROUND = np.mgrid[-14:15:2, -14:15:2]  # the lightning up to some 60 km from the storm is what is compared
BACK_MIN = (10, 20, 30)  # with these images before
SPEEDS = np.meshgrid(np.arange(-126, 127, 7.0), np.arange(-126, 127, 7.0))  # every course that is tried
NEAR_BEST = 0.05  # the answer is the middle of the courses that match almost as well as the best one
WIND_SHARE = 0.5  # against 1 for a lightning that matches perfectly
LEVELS = ("700 mb", "500 mb")  # some 3 and 6 km high: the wind that carries a storm, below its anvil
MOST_KMH = 500
PLACE = 0.1  # degrees: the page gets the flashes of each place together, up to some 1,200 places
SMALL_PLACE = 0.05  # the same, to count them: 96 of every 100 notices of a strong storm stay the same
TOGETHER = 0.4  # the lightning of some 40 km goes the same way


def polar(motion: Motion) -> tuple[float, float]:
    """Speed and bearing."""
    return math.hypot(*motion), math.degrees(math.atan2(*motion)) % 360


def steering(utc: datetime, fetch: Callable[..., bytes] = goes.fetch) -> np.ndarray:
    """The wind to the east and to the north at each whole degree, as in `tropopause.read`."""
    wind = np.stack(
        [np.mean([gfs.field(f"{part}:{z}", utc, fetch) for z in LEVELS], axis=0) for part in ("UGRD", "VGRD")]
    )
    if not (np.abs(wind * 3.6) < MOST_KMH).all():  # not a number fails too
        raise goes.SatelliteError("impossible wind in the model")
    return wind * 3.6


def _crowding(flashes: np.ndarray) -> np.ndarray:
    """How many flashes there are around each place of the area."""
    counts = np.zeros(SHAPE, dtype="f4")
    rows, cols = _cell_of(flashes[:, 0], flashes[:, 1])
    inside = (rows >= 0) & (rows < SHAPE[0]) & (cols >= 0) & (cols < SHAPE[1])
    np.add.at(counts, (rows[inside], cols[inside]), 1)
    return gaussian_filter(counts, SPREAD)


def _cell_of(lat, lon):
    return np.rint((goes.NORTH - lat) / ROW).astype(int), np.rint((lon - goes.WEST) / COL).astype(int)


def _look(crowding: np.ndarray, rows: np.ndarray, cols: np.ndarray) -> np.ndarray:
    """The lightning at those cells less its mean over the last two axes; there is none out of the area."""
    inside = (rows >= 0) & (rows < SHAPE[0]) & (cols >= 0) & (cols < SHAPE[1])
    found = np.where(inside, crowding[rows.clip(0, SHAPE[0] - 1), cols.clip(0, SHAPE[1] - 1)], 0)
    return found - found.mean(axis=(-2, -1), keepdims=True)


def _match(now: np.ndarray, before: list, lat: float, lon: float) -> tuple[Motion, float] | None:
    """The course that best takes the lightning of the images before to that of now, and how well, up to 1."""
    row, col = (goes.NORTH - lat) / ROW + AROUND[0], (lon - goes.WEST) / COL + AROUND[1]
    here = _look(now, np.rint(row).astype(int), np.rint(col).astype(int))
    if not before or not here.any():
        return None
    east, north = SPEEDS
    down = (north / (DEGREE_KM * ROW))[..., None, None]  # cells per hour
    left = (-east / (DEGREE_KM * math.cos(math.radians(lat)) * COL))[..., None, None]
    score = np.zeros(east.shape)
    for hours, crowding in before:
        rows, cols = np.rint(row + down * hours).astype(int), np.rint(col + left * hours).astype(int)
        there = _look(crowding, rows, cols)
        size = np.sqrt((here**2).sum() * (there**2).sum(axis=(2, 3)))
        score += (here * there).sum(axis=(2, 3)) / np.maximum(size, 1e-9) / len(before)
    best = float(score.max())
    if best <= 0:
        return None
    weight = np.clip(score - best + NEAR_BEST, 0, None)
    return tuple(float((speed * weight).sum() / weight.sum()) for speed in SPEEDS), best


def _wind_at(wind: np.ndarray, lat: float, lon: float) -> Motion:
    return tuple(float(map_coordinates(part, [[90 - lat], [lon % 360]], order=1)[0]) for part in wind)


def guide(
    now: np.ndarray, before: list[tuple[float, np.ndarray]], wind: np.ndarray | None
) -> Callable[[float, float], Motion | None]:
    """A function that tells how the storm of a place is moving, or None.

    `now` has the flashes of the image, `before` those of the earlier ones with their age in hours, and `wind`
    is that of `steering`.
    """
    crowding = _crowding(now)
    past = [(hours, _crowding(flashes)) for hours, flashes in before if len(flashes)]

    def motion(lat: float, lon: float) -> Motion | None:
        known = [] if wind is None else [(_wind_at(wind, lat, lon), WIND_SHARE)]
        if found := _match(crowding, past, lat, lon):
            known.append(found)
        total = sum(share for _, share in known)
        if not total:
            return None
        return tuple(sum(course[i] * share for course, share in known) / total for i in (0, 1))

    return motion


def gathered(flashes: np.ndarray, step: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The flashes by place, of `step` degrees: the place, the middle of its flashes and how many they are."""
    places, which, counts = np.unique(
        np.rint(flashes / step).astype(int), axis=0, return_inverse=True, return_counts=True
    )
    middles = np.stack([np.bincount(which.ravel(), flashes[:, i]) for i in (0, 1)], axis=1) / counts[:, None]
    return places, middles, counts


def carried(flashes: np.ndarray, guide: Callable[[float, float], Motion | None]) -> list[list[float]]:
    """The lightning gathered by place: longitude, latitude, flashes, and speed to the east and north."""
    places, middles, counts = gathered(flashes, PLACE)
    course = cache(lambda row, col: guide(row * TOGETHER, col * TOGETHER) or (0.0, 0.0))
    boxes = np.rint(places * PLACE / TOGETHER).astype(int).tolist()
    return [
        [round(lon, 2), round(lat, 2), count, *(round(speed) for speed in course(*box))]
        for (lat, lon), count, box in zip(middles.tolist(), counts.tolist(), boxes, strict=True)
    ]


def crowded(flashes: np.ndarray) -> list[list[float]]:
    """The lightning of a few minutes, to count it around a town: longitude, latitude and flashes."""
    _, middles, counts = gathered(flashes, SMALL_PLACE)
    pairs = zip(middles.tolist(), counts.tolist(), strict=True)
    return [[round(lon, 2), round(lat, 2), count] for (lat, lon), count in pairs]
