"""Measures how far the projected positions fall from the real ones on past storms.

uv run python -m scripts.backtest --from 2026-12-22T21:00Z --to 2026-12-23T01:00Z

Give --from and --to again to add another night.
"""

import argparse
import logging
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np

from yunque import cells, glm, goes, motion, tracks

log = logging.getLogger("backtest")

CACHE = Path(".cache/crops")


@dataclass(frozen=True)
class Result:
    minutes: int
    count: int  # projections compared with the same cell later
    lost: int  # projections whose cell was gone, merged or renamed by then
    p50_km: float
    p80_km: float
    still_p80_km: float  # the same error if every cell were assumed to stand still


def load(start: datetime, end: datetime, cache: Path = CACHE) -> Iterator[tuple[goes.Image, np.ndarray]]:
    """Crops and flashes of the window, downloaded once and kept on disk."""
    cache.mkdir(parents=True, exist_ok=True)
    for key in goes.keys_since(start, end):
        utc = goes.scan_start(key)
        path = cache / f"{utc:%Y%m%dT%H%MZ}.npz"
        if not path.exists():
            log.info("downloading %s", key)
            image = goes.download(key)
            np.savez_compressed(path, top_c=image.top_c, y=image.y, x=image.x)
        lightning = path.with_name(f"{path.stem}_flashes.npy")
        if not lightning.exists():
            np.save(lightning, glm.flashes(utc))
        with np.load(path) as data:
            yield goes.Image(utc, data["top_c"], data["y"], data["x"]), np.load(lightning)


def winds(utc: datetime, cache: Path = CACHE.parent / "winds") -> np.ndarray:
    """The wind of the nearest three hours, the steps of the model, downloaded once and kept on disk."""
    slot = datetime.fromtimestamp(round(utc.timestamp() / 10800) * 10800, UTC)
    path = cache / f"{slot:%Y%m%dT%H}.npy"
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        np.save(path, motion.steering(slot))
    return np.load(path)


def follow(
    images: Iterable[tuple[goes.Image, np.ndarray]], winds: Callable[[datetime], np.ndarray] | None = None
) -> list[tracks.State]:
    state, states, seen = tracks.EMPTY, [], {}
    for image, flashes in images:
        seen[image.utc] = flashes
        ages = [(m / 60, image.utc - timedelta(minutes=m)) for m in motion.BACK_MIN]
        before = [(hours, seen[utc]) for hours, utc in ages if utc in seen]
        guide = motion.guide(flashes, before, winds(image.utc) if winds else None)
        state = tracks.update(state, cells.detect(image, flashes), image.utc, guide)
        states.append(state)
    return states


def evaluate(states: list[tracks.State], minutes: int) -> Result:
    later = {s.utc: {t.id: t.points[-1].spot for t in s.tracks} for s in states}
    errors, still, lost = [], [], 0
    for state in states:
        future = later.get(state.utc + timedelta(minutes=minutes))
        if future is None:
            continue
        for track in state.tracks:
            if track.speed_kmh is None:
                continue
            real = future.get(track.id)
            if real is None:
                lost += 1
                continue
            here = track.points[-1].spot
            lat, lon = tracks.move(*here, track.bearing_deg, track.speed_kmh * minutes / 60)
            errors.append(tracks.distance_km(lat, lon, *real))
            still.append(tracks.distance_km(*here, *real))
    if not errors:
        return Result(minutes, 0, lost, float("nan"), float("nan"), float("nan"))
    p50, p80 = np.percentile(errors, [50, 80])
    return Result(minutes, len(errors), lost, float(p50), float(p80), float(np.percentile(still, 80)))


def growth(states: list[tracks.State], minutes: int) -> dict[str, tuple[int, int]]:
    """For each trend, how many of the cells that could be followed were larger later."""
    later = {s.utc: {t.id: t.cell for t in s.tracks} for s in states}
    counts: dict[str, tuple[int, int]] = {}
    for state in states:
        future = later.get(state.utc + timedelta(minutes=minutes), {})
        for track in state.tracks:
            if track.trend is not None and track.id in future:
                grew, total = counts.get(track.trend, (0, 0))
                larger = future[track.id].area_km2 > track.cell.area_km2
                counts[track.trend] = (grew + larger, total + 1)
    return counts


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="start", type=datetime.fromisoformat, action="append", required=True)
    parser.add_argument("--to", dest="end", type=datetime.fromisoformat, action="append", required=True)
    args = parser.parse_args()
    if len(args.start) != len(args.end):
        parser.error(f"each --from needs its --to: got {len(args.start)} and {len(args.end)}")
    images = (pair for window in zip(args.start, args.end, strict=True) for pair in load(*window))
    states = follow(images, winds)
    log.info("%d images", len(states))
    for minutes in (30, 60):
        r = evaluate(states, minutes)
        log.info(
            "%d min: %d projections, %d lost, error p50 %.1f km, p80 %.1f km (standing still: p80 %.1f km)",
            r.minutes, r.count, r.lost, r.p50_km, r.p80_km, r.still_p80_km,
        )  # fmt: skip

    for trend, (grew, total) in growth(states, 30).items():
        log.info("%s: %d of %d were larger 30 min later", trend, grew, total)


if __name__ == "__main__":
    main()
