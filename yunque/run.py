"""One complete run: new images in, data for the page out.

uv run python -m yunque.run --out public
"""

import argparse
import hashlib
import json
import logging
import re
import shutil
import sys
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path

import numpy as np

from yunque import alerts, cells, clouds, glm, goes, height, metar, motion, render, tracks, tropopause, wide

log = logging.getLogger("yunque")

# Raise it when a change moves the cells or the lines: the last 2 hours are then worked out again.
METHOD = 6
FRAMES = 12
KEEP_TURNS = 5000  # about 1 MB; the page never reads this file
MOST_LOST = 5  # pictures of the published page that may fail before it is taken as down
LOOKBACK = timedelta(minutes=140)  # enough for 12 images even when NOAA publishes late

# 80th percentile of the error in scripts/backtest.py (see README): 40.3 and 68.6 km.
MARGINS_KM = {"30": 41, "60": 69}
BOUNDS = goes.MAP._asdict()
WIDE_BOUNDS = wide.AREA._asdict()
PICTURES = ("url", "clouds", "wide", "wide_clouds")  # of a frame. Only the first one is always there

SITE = Path(__file__).parent.parent / "site"
# What is published now: the page is at https://yunque-ar.pages.dev, that reads data/ from here.
MOVED = SITE.parent / "moved"
FRAME_URL = re.compile(r"frames/\d{8}T\d{4}Z(-wide)?(-clouds)?\.webp")


def _pictures(frames: list[dict]) -> list[str]:
    """The files of some frames: the storms and, if they could be read, the clouds and the wide ones."""
    urls = [url for f in frames for url in (f["url"], *map(f.get, PICTURES[1:])) if url is not None]
    if not all(FRAME_URL.fullmatch(url) for url in urls):
        raise ValueError("unexpected frame name")
    return urls


def _load_previous(path: Path, now: datetime) -> tuple[tracks.State, list[dict]]:
    """Last published state; from zero when there is none or it is damaged."""
    # An open page follows its chosen cell by id, so a new start must not repeat the old ones.
    zero = tracks.State(utc=None, next_id=int(now.timestamp()), tracks=())
    if not path.exists():
        return zero, []
    try:
        data = json.loads(path.read_text("utf-8"))
        if data.get("method") != METHOD or data.get("bounds") != BOUNDS:  # old pictures would be stretched
            log.info("previous data was worked out in another way or over another area, starting from zero")
            return zero, []
        state, frames = tracks.from_json(data), list(data["frames"])
        if data.get("wide_bounds") != WIDE_BOUNDS:
            frames = [{k: v for k, v in f.items() if not k.startswith("wide")} for f in frames]
        if state.utc is None or state.utc > now:  # also fails without a time zone
            raise ValueError(f"impossible image time: {state.utc}")
        if not isinstance(state.next_id, int):
            raise ValueError("next_id is not a number")
        _pictures(frames)
        return state, frames
    except (ValueError, KeyError, TypeError) as error:
        log.warning("previous data is damaged, starting from zero: %s", error)
        return zero, []


def _flashes(start: datetime, read: Callable[[datetime], np.ndarray]) -> np.ndarray | None:
    """Without lightning data the map goes on; the page says that there is none."""
    try:
        return read(start)
    except goes.SatelliteError as error:
        log.warning("no lightning data: %s", error)
        return None


def _recent(now: datetime, read: Callable[[datetime], tuple[np.ndarray, datetime]]) -> dict | None:
    """The lightning of the last minutes, newer than the image. Without it, no strong storm is announced."""
    try:
        flashes, end = read(now)
    except goes.SatelliteError as error:
        log.warning("no recent lightning: %s", error)
        return None
    return {"utc": tracks.iso(end), "places": motion.crowded(flashes)}


def _heights(image: goes.Image, read: Callable[[goes.Image], np.ndarray]) -> np.ndarray | None:
    """Without the cloud height the map goes on, and the page does not mention it."""
    try:
        return read(image)
    except goes.SatelliteError as error:
        log.warning("no cloud height: %s", error)
        return None


def _clouds(image: goes.Image, read: Callable[[goes.Image], np.ndarray]) -> bytes | None:
    """Without the clouds the map goes on, and their view says that this image has none."""
    try:
        return render.clouds(image, read(image))
    except goes.SatelliteError as error:
        log.warning("no clouds: %s", error)
        return None


def _around(key: str, name: str, read: Callable, covers: Callable) -> dict[str, bytes]:
    """The wide pictures of one image by the name of their file. Without them there is only the map area."""
    drawn = {}
    try:
        image = read(key)
        drawn[f"{name}-wide.webp"] = render.frame(image, wide.SHEET)
        drawn[f"{name}-wide-clouds.webp"] = render.clouds(image, covers(image), wide.SHEET)
    except goes.SatelliteError as error:
        log.warning("no wide picture: %s", error)
    return drawn


def _tropopause(now: datetime, read: Callable[[datetime], np.ndarray]) -> np.ndarray | None:
    """Without the one of the day, the usual one of the month sets the levels."""
    try:
        return read(now)
    except goes.SatelliteError as error:
        log.warning("no tropopause of the day: %s", error)
        return None


def _winds(now: datetime, read: Callable[[datetime], np.ndarray]) -> np.ndarray | None:
    """Without the wind, the lightning alone tells where the storms go."""
    try:
        return read(now)
    except goes.SatelliteError as error:
        log.warning("no wind: %s", error)
        return None


def _course(line: list[tuple[float, float]], guide: tracks.Guide) -> dict:
    """The motion of an active core, for the page."""
    lons, lats = zip(*line, strict=True)
    found = guide(sum(lats) / len(lats), sum(lons) / len(lons))
    speed, bearing = motion.polar(found) if found else (None, None)
    return {
        "speed_kmh": None if found is None else round(speed, 1),
        "bearing_deg": None if found is None else round(bearing, 1) % 360,
    }


def _turns(path: Path, airports: list[dict], state: tracks.State) -> list[dict]:
    """The wind turns seen so far and how each cell was moving. Kept to be studied: no arrow uses them."""
    try:
        kept = list(json.loads(path.read_text("utf-8"))) if path.exists() else []
        known = {(t["airport"], t["cell"], t["to_utc"]) for t in kept}
    except (ValueError, KeyError, TypeError) as error:
        log.warning("the kept wind turns are damaged, starting again: %s", error)
        kept, known = [], set()
    turns = {a["code"]: a["turn"] for a in airports if a["turn"]}
    new = [
        {
            "airport": code,
            "cell": t.id,
            **turns[code],
            "bearing_deg": t.bearing_deg,
            "speed_kmh": t.speed_kmh,
            "image_utc": tracks.iso(state.utc),
        }
        for t in state.tracks
        for code in t.cell.airports
        if code in turns and (code, t.id, turns[code]["to_utc"]) not in known
    ]
    return [*kept, *new][-KEEP_TURNS:]


def run(
    out: Path,
    now: datetime,
    list_keys: Callable[[datetime, datetime], list[str]] = goes.keys_since,
    download: Callable[[str], goes.Image] = goes.download,
    flashes: Callable[[datetime], np.ndarray] = glm.flashes,
    airports: Callable[[datetime], list[dict] | None] = metar.airports,
    heights: Callable[[goes.Image], np.ndarray] = height.heights,
    ceiling: Callable[[datetime], np.ndarray] = tropopause.read,
    covers: Callable[[goes.Image], np.ndarray] = clouds.probability,
    winds: Callable[[datetime], np.ndarray] = motion.steering,
    fresh: Callable[[datetime], tuple[np.ndarray, datetime]] = glm.latest,
    around: Callable[[str], goes.Image] = wide.read,
    around_covers: Callable[[goes.Image], np.ndarray] = wide.cover,
) -> int:
    """Processes every image that is not published yet. Returns how many were added."""
    data_dir = out / "data"
    json_path = data_dir / "cells.json"
    state, frames = _load_previous(json_path, now)
    keys = list_keys(now - LOOKBACK, now)[-FRAMES:]
    new = [k for k in keys if state.utc is None or goes.scan_start(k) > state.utc]
    if not new and state.utc is None:
        raise goes.SatelliteError("no data: nothing published before and no image listed")
    if not new:
        log.info("no new image since %s", state.utc)
        return 0

    reports = airports(now)
    places = {a["code"]: (a["lat"], a["lon"]) for a in reports or ()}
    tropopause_c, wind = _tropopause(now, ceiling), _winds(now, winds)
    flashes_of = cache(lambda start: _flashes(start, flashes))  # each image looks at those before it too
    drawn: dict[str, bytes] = {}
    added = incomplete = 0
    scale: list[list[float]] = []  # the height of each colour in the latest image
    outside = None  # flashes far from every cell in the latest image
    courses: list[dict] = []  # of the active cores of the latest image
    for key in new:
        try:
            image = download(key)
        except goes.SatelliteError as error:
            log.warning("skipping one image: %s", error)
            incomplete += isinstance(error, goes.IncompleteImage)
            continue
        starts = [image.utc - timedelta(minutes=m) for m in (0, *motion.BACK_MIN)]
        with ThreadPoolExecutor() as pool:
            seen, *past = pool.map(flashes_of, starts)
        before = [(m / 60, f) for m, f in zip(motion.BACK_MIN, past, strict=True) if f is not None]
        guide = None if seen is None else motion.guide(seen, before, wind)
        metres = _heights(image, heights)
        scale = [] if metres is None else height.scale(image, metres)
        tops = None if metres is None else height.agree(image, metres, scale)
        found = cells.detect(image, seen, places, tops, tropopause_c)
        outside = None if seen is None else len(seen) - sum(c.flashes or 0 for c in found)
        state = tracks.update(state, found, image.utc, guide)
        name = f"frames/{image.utc:%Y%m%dT%H%MZ}"
        url, cover_url = f"{name}.webp", None
        drawn[url] = render.frame(image)
        if cover := _clouds(image, covers):
            cover_url = f"{name}-clouds.webp"
            drawn[cover_url] = cover
        extra = _around(key, name, around, around_covers)
        drawn |= extra
        lines = None if seen is None else cells.active_cores(image, seen)
        courses = [_course(line, guide) for line in lines or []]
        shown = {"utc": tracks.iso(image.utc), "url": url, "clouds": cover_url, "cores": lines}
        for kind, end in (("wide", "-wide.webp"), ("wide_clouds", "-wide-clouds.webp")):
            shown[kind] = name + end if name + end in extra else None
        frames = [*frames, shown]
        latest = seen, guide
        added += 1
        log.info("%s: %d cells", tracks.iso(image.utc), len(state.tracks))
    if not drawn and incomplete == len(new) and state.utc is not None:
        # The satellite answers and its images have holes: the page keeps the last whole one, which it
        # shows as late, and the alerts that are published after this still go out.
        return 0
    if not drawn:
        raise goes.SatelliteError(f"none of the {len(new)} new images could be read")

    oldest = tracks.iso(state.utc - LOOKBACK)  # after an outage, older pictures are not "the last 2 hours"
    frames = [f for f in frames if f["utc"] >= oldest][-FRAMES:]
    keep = set(_pictures(frames))
    (data_dir / "frames").mkdir(parents=True, exist_ok=True)
    for url in keep & drawn.keys():
        (data_dir / url).write_bytes(drawn[url])
    near = {code for t in state.tracks for code in t.cell.airports}

    def matters(a: dict) -> bool:
        return a["code"] in near or bool(a["view"]) or bool(a["taf"] and a["taf"]["storm"])

    payload = {
        "method": METHOD,
        "generated_utc": tracks.iso(now),
        "bounds": BOUNDS,
        "wide_bounds": WIDE_BOUNDS,
        "frames": frames,
        "margins_km": MARGINS_KM,
        "scale_km": scale,
        "flashes_outside": outside,
        "airports": None if reports is None else [a for a in reports if matters(a)],
        "cores": courses,  # in the order of the lines of the last frame
        "lightning": None if latest[0] is None else motion.carried(*latest),
        "recent": _recent(now, fresh),
        **tracks.to_json(state),
    }
    json_path.write_text(json.dumps(payload, separators=(",", ":")), "utf-8", newline="\n")
    turns = _turns(data_dir / "turns.json", reports or [], state)
    (data_dir / "turns.json").write_text(json.dumps(turns, separators=(",", ":")), "utf-8", newline="\n")
    for path in (data_dir / "frames").iterdir():
        if f"frames/{path.name}" not in keep:
            path.unlink()
    return added


def _restore_pictures(base: str, frames: list[dict]) -> dict[str, bytes] | None:
    """The pictures of some frames that can be read, or None when too many cannot."""
    pictures, lost = {}, 0
    for url in _pictures(frames):
        try:
            pictures[url] = goes.fetch(f"{base}/{url}", tries=2)
        except goes.SatelliteError as error:
            log.warning("no %s to continue from: %s", url, error)
            lost += 1
            if lost > MOST_LOST:
                return None  # the site is down: asking for the rest could take longer than a run may
    return pictures


def restore(site_url: str, out: Path) -> None:
    """Brings back the data of the published page. An older picture that cannot be read is left out;
    without the latest one the images start from zero. The alerts and the turns do not depend on them."""
    base = f"{site_url.rstrip('/')}/data"
    (out / "data").mkdir(parents=True, exist_ok=True)
    for name in ("turns.json", "alerts.json"):
        try:
            (out / "data" / name).write_bytes(goes.fetch(f"{base}/{name}", tries=2))
        except goes.SatelliteError as error:
            log.warning("no %s to continue from: %s", name, error)
    try:
        raw = goes.fetch(f"{base}/cells.json", tries=2)
        data = json.loads(raw)
        frames = list(data["frames"])
        pictures = _restore_pictures(base, frames)
        if pictures is None or not frames or frames[-1]["url"] not in pictures:
            log.warning("no published images to continue from, starting from zero")
            return
    except (goes.SatelliteError, ValueError, KeyError, TypeError) as error:
        log.warning("no published data to continue from, starting from zero: %s", error)
        return
    if set(_pictures(frames)) - pictures.keys():
        data["frames"] = [
            {k: None if k in PICTURES and v not in pictures else v for k, v in f.items()}
            for f in frames
            if f["url"] in pictures
        ]
        raw = json.dumps(data, separators=(",", ":")).encode()
    (out / "data" / "frames").mkdir(exist_ok=True)
    for url, content in pictures.items():
        (out / "data" / url).write_bytes(content)
    (out / "data" / "cells.json").write_bytes(raw)


def publish_site(out: Path, site: Path = SITE) -> None:
    """Copies the page. A browser keeps its files for 10 minutes: their addresses change with them,
    so that a new page never runs an old style or script."""
    shutil.copytree(site, out, dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.test.js", "package.json"))
    ours = [*site.glob("*.js"), *site.glob("*.css")]
    names = sorted(p.name for p in ours if not p.name.endswith(".test.js"))
    version = hashlib.sha256(b"".join((site / name).read_bytes() for name in names)).hexdigest()[:8]
    either = "|".join(map(re.escape, names))
    # "app.js" and './geo.js', not the files of others under vendor/.
    address = re.compile(rf"""(["'](?:\./)?(?:{either}))(?=["'])""")
    for name in ["index.html", *(n for n in names if n.endswith(".js"))]:
        page = out / name
        page.write_text(address.sub(rf"\1?v={version}", page.read_text("utf-8")), "utf-8", newline="\n")


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="folder of the finished page")
    parser.add_argument("--restore", metavar="URL", help="published page to continue from")
    args = parser.parse_args()
    if args.restore:
        restore(args.restore, args.out)
    try:
        added = run(args.out, datetime.now(UTC))
    except goes.SatelliteError as error:
        log.error("%s", error)
        return 1
    alerts.update(args.out / "data" / "alerts.json", datetime.now(UTC))
    publish_site(args.out, MOVED)
    log.info("%d new images", added)
    return 0


if __name__ == "__main__":
    sys.exit(main())
