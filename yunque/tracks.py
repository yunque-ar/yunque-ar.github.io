"""Follows each cell from one image to the next: direction, speed and trend."""

import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import pairwise
from statistics import median

from yunque.cells import Cell
from yunque.motion import Motion, polar

Guide = Callable[[float, float], Motion | None]  # what `motion.guide` gives

EARTH_KM = 6371.0
GATE_KM = 15.0  # a centre can jump this much because the shape of the cell changed
GATE_KMH = 90.0  # plus this much for each hour between images
MAX_GAP = timedelta(minutes=40)  # after a longer gap the cells start again
TREND_WINDOW = timedelta(minutes=30)
SPEED_WINDOW = timedelta(minutes=60)
SPEED_POINTS = 3  # with two images, a neighbour taken for the cell itself is enough to turn the arrow
KEEP = timedelta(minutes=120)  # the path, for every picture the page can show
TREND_C = 2.0
FLASH_WINDOW = timedelta(minutes=10)
FLASH_CHANGE = 0.25  # a change smaller than this part of the larger count is noise
FLASH_MIN = 10  # and so is a difference of fewer flashes than these


@dataclass(frozen=True)
class Point:
    utc: datetime
    lat: float
    lon: float
    top_c: float
    spot: tuple[float, float]  # the point on the map: where its lightning crowds, or its highest top
    flashes: int | None = None
    electric: bool = False  # which of the two the spot is
    height_km: float | None = None


@dataclass(frozen=True)
class Track:
    id: str
    cell: Cell
    points: tuple[Point, ...]
    speed_kmh: int | float | None = None
    bearing_deg: int | float | None = None
    trend: str | None = None
    flash_trend: str | None = None


@dataclass(frozen=True)
class State:
    utc: datetime | None
    next_id: int
    tracks: tuple[Track, ...]


EMPTY = State(utc=None, next_id=1, tracks=())


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_KM * math.asin(math.sqrt(h))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Direction of travel from the first point to the second, clockwise from north."""
    p1, p2, dlon = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    east = math.sin(dlon) * math.cos(p2)
    north = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlon)
    return math.degrees(math.atan2(east, north)) % 360


def move(lat: float, lon: float, bearing: float, km: float) -> tuple[float, float]:
    """Point reached after travelling km from (lat, lon)."""
    p1, b, d = math.radians(lat), math.radians(bearing), km / EARTH_KM
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    dlon = math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), lon + math.degrees(dlon)


def _match(previous: tuple[Track, ...], found: list[Cell], gate_km: float) -> dict[int, Track]:
    """Closest pairs first; each track and each cell is used once."""
    pairs = sorted(
        (distance_km(t.cell.lat, t.cell.lon, c.lat, c.lon), t.id, i)
        for t in previous
        for i, c in enumerate(found)
    )
    by_id = {t.id: t for t in previous}
    matches: dict[int, Track] = {}
    used: set[str] = set()
    for km, track_id, i in pairs:
        if km > gate_km:
            break
        if i not in matches and track_id not in used:
            matches[i] = by_id[track_id]
            used.add(track_id)
    return matches


def _trend(change_c: float) -> str:
    if change_c <= -TREND_C:
        return "cooling"
    return "warming" if change_c >= TREND_C else "steady"


def _flash_trend(last: Point, now: Point) -> str | None:
    if last.flashes is None or now.flashes is None or now.utc - last.utc != FLASH_WINDOW:
        return None  # after a missing image, the flashes in between were not counted
    change = now.flashes - last.flashes
    if abs(change) < max(FLASH_MIN, FLASH_CHANGE * max(now.flashes, last.flashes)):
        return "steady"
    return "rising" if change > 0 else "falling"


def _median_step(path: list[tuple[datetime, tuple[float, float]]]) -> tuple[float, float]:
    """Kilometres per hour to the east and to the north, from the median of the steps between images.

    When cells merge or split the centre jumps without any real movement. The median ignores that step;
    the distance from the first point to the last one would turn the arrow.
    """
    east, north = [], []
    for (before, a), (after, b) in pairwise(path):
        kmh = distance_km(*a, *b) / ((after - before) / timedelta(hours=1))
        angle = math.radians(bearing_deg(*a, *b))
        east.append(kmh * math.sin(angle))
        north.append(kmh * math.cos(angle))
    return median(east), median(north)


def _velocity(points: tuple[Point, ...]) -> tuple[float, float]:
    """Speed and bearing: halfway between the motion of the cloud and that of its lightning.

    The wind carries the top ahead of the storm, and the crowds of flashes come and go: together they told
    better where the lightning would be, see "Where the point is" in the README.
    """
    motions = [_median_step([(p.utc, (p.lat, p.lon)) for p in points])]
    crowds = [(p.utc, p.spot) for p in points if p.electric]
    if len(crowds) >= SPEED_POINTS:
        motions.append(_median_step(crowds))
    e, n = (sum(part) / len(motions) for part in zip(*motions, strict=True))
    return round(math.hypot(e, n), 1), round(math.degrees(math.atan2(e, n)) % 360, 1)


def _point(cell: Cell, utc: datetime, expected: tuple[float, float] | None = None) -> Point:
    """The largest crowd of flashes, or the coldest top.

    In a cell already followed, the one nearest to where its point should be by now.
    """
    spots = cell.crowds or cell.peaks or ((cell.lat, cell.lon),)
    spot = min(spots, key=lambda p: distance_km(*expected, *p)) if expected else spots[0]
    return Point(utc, cell.lat, cell.lon, cell.top_c, spot, cell.flashes, bool(cell.crowds), cell.height_km)


def _course(point: Point, guide: Guide | None) -> tuple[float, float] | None:
    """Speed and bearing of a cell with lightning, which do not depend on which cell it was before."""
    motion = guide(*point.spot) if guide and point.electric else None
    if motion is None:
        return None
    speed, bearing = polar(motion)
    return round(speed, 1), round(bearing, 1) % 360


def _begin(name: str, cell: Cell, utc: datetime, guide: Guide | None) -> Track:
    point = _point(cell, utc)
    return Track(name, cell, (point,), *(_course(point, guide) or (None, None)))


def _continue(track: Track, cell: Cell, utc: datetime, guide: Guide | None) -> Track:
    last, expected = track.points[-1], track.points[-1].spot
    if track.speed_kmh is not None:
        expected = move(
            *expected, track.bearing_deg, track.speed_kmh * ((utc - last.utc) / timedelta(hours=1))
        )
    points = tuple(p for p in track.points if utc - p.utc <= KEEP) + (_point(cell, utc, expected),)
    first = next(p for p in points if utc - p.utc <= TREND_WINDOW or p is points[-2])
    recent = tuple(p for p in points if utc - p.utc <= SPEED_WINDOW)
    own = _velocity(recent) if len(recent) >= SPEED_POINTS else (None, None)
    speed, bearing = _course(points[-1], guide) or own
    return Track(
        id=track.id,
        cell=cell,
        points=points,
        speed_kmh=speed,
        bearing_deg=bearing,
        trend=_trend(cell.top_c - first.top_c),
        flash_trend=_flash_trend(last, points[-1]),
    )


def update(state: State, found: list[Cell], utc: datetime, guide: Guide | None = None) -> State:
    """State after a new image. An image that is not newer than the last one changes nothing.

    A cell with lightning takes its course from `guide`; the others, from their own steps.
    A cell at sea is matched and then left out: if not, a neighbour on land could take its name and its path.
    """
    if state.utc is not None and utc <= state.utc:
        return state
    gap = utc - state.utc if state.utc else timedelta(0)
    gate_km = GATE_KM + GATE_KMH * (gap / timedelta(hours=1))
    matches = _match(state.tracks, found, gate_km) if gap <= MAX_GAP else {}
    next_id, tracks = state.next_id, []
    for i, cell in enumerate(found):
        if cell.at_sea:
            continue
        if i in matches:
            tracks.append(_continue(matches[i], cell, utc, guide))
        else:
            tracks.append(_begin(f"c{next_id:04d}", cell, utc, guide))
            next_id += 1
    return State(utc, next_id, tuple(tracks))


def iso(utc: datetime) -> str:
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def to_json(state: State) -> dict:
    return {
        "image_utc": iso(state.utc) if state.utc else None,
        "next_id": state.next_id,
        "cells": [
            {
                "id": t.id,
                "level": t.cell.level,
                "lat": t.points[-1].spot[0],
                "lon": t.points[-1].spot[1],
                "area_km2": t.cell.area_km2,
                "top_c": t.cell.top_c,
                "height_km": t.cell.height_km,
                "tropopause_c": t.cell.tropopause_c,
                "trend": t.trend,
                "flashes": t.cell.flashes,
                "flash_trend": t.flash_trend,
                "bearing_deg": t.bearing_deg,
                "speed_kmh": t.speed_kmh,
                "airports": t.cell.airports,
                "area": t.cell.area,
                # The point, the temperature of the highest top, the centre of the cell, its flashes,
                # whether the point is where they crowd, and its height.
                "track": [
                    [iso(p.utc), *p.spot, p.top_c, p.lat, p.lon, p.flashes, p.electric, p.height_km]
                    for p in t.points
                ],
            }
            for t in state.tracks
        ],
    }


def _points(track: list) -> tuple[Point, ...]:
    return tuple(
        Point(datetime.fromisoformat(utc), lat, lon, top, (spot_lat, spot_lon), flashes, electric, km)
        for utc, spot_lat, spot_lon, top, lat, lon, flashes, electric, km in track
    )


def from_json(data: dict) -> State:
    tracks = tuple(
        Track(
            id=c["id"],
            cell=Cell(c["level"], *c["track"][-1][4:6], c["area_km2"], c["top_c"], flashes=c["flashes"]),
            points=_points(c["track"]),
            speed_kmh=c["speed_kmh"],
            bearing_deg=c["bearing_deg"],
            trend=c["trend"],
            flash_trend=c["flash_trend"],
        )
        for c in data["cells"]
    )
    utc = datetime.fromisoformat(data["image_utc"]) if data["image_utc"] else None
    return State(utc, data["next_id"], tracks)
