"""One complete run, with a fake bucket."""

import json
import re
import shutil
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from tests.helpers import image
from yunque import goes, render, run, wide

NOON = datetime(2026, 12, 22, 22, 0, tzinfo=UTC)


@pytest.fixture(autouse=True, scope="module")
def small_pictures():
    """A tenth of the real width: a run draws 12 pictures, and tests/test_render.py checks the real ones."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(render, "WIDTH", render.WIDTH // 10)
        patch.setattr(render, "HEIGHT", render.HEIGHT // 10)
        patch.setattr(wide, "SHEET", render.sheet(wide.AREA, wide.SHEET.width // 10))
        render._grid_scan.cache_clear()
        yield
    render._grid_scan.cache_clear()


class Bucket:
    """One image every 10 min with a cell that moves east."""

    def __init__(self, broken=()):
        self.broken, self.downloads = set(broken), 0

    def keys(self, start, end):
        times = [NOON + timedelta(minutes=10 * i) for i in range(-12, 30)]
        return [f"_s{t:%Y%j%H%M}" for t in times if start <= t <= end]

    def download(self, key):
        self.downloads += 1
        minutes = (goes.scan_start(key) - NOON) / timedelta(minutes=1)
        if minutes in self.broken:
            raise goes.SatelliteError("broken image")
        return image([(-31.4, -64.2 + minutes * 0.005, 10, -65)], minutes)


def snapshot(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def lightning(end):
    """Three flashes on the cell and one far from it."""
    minutes = (end - NOON) / timedelta(minutes=1)
    return np.array([(-31.4, -64.2 + minutes * 0.005)] * 3 + [(-40.0, -60.0)])


def high(image):
    """Every cloud reaches 14 km."""
    return np.full(image.top_c.shape, 14000.0)


def ceiling(utc):
    """A tropopause at -66 degrees Celsius over the whole world."""
    return np.full((181, 360), -66.0)


def clear(image):
    """No clouds at all."""
    return np.zeros(image.top_c.shape)


def windless(utc):
    """The model without its wind."""
    raise goes.SatelliteError("no run of the model")


def quiet(now):
    """No flash in the latest minutes."""
    return np.empty((0, 2)), now


def execute(
    out,
    now,
    bucket,
    flashes=lightning,
    heights=high,
    tropopause=ceiling,
    covers=clear,
    winds=windless,
    latest=quiet,
    around=None,
):
    sources = bucket.keys, bucket.download, flashes, lambda _: [], heights, tropopause, covers, winds, latest
    # The hand-made image stands for the wide one too.
    return run.run(out, now, *sources, around or Bucket().download, covers)


def read(out):
    return json.loads((out / "data" / "cells.json").read_text("utf-8"))


def test_first_run_builds_the_last_frames_and_an_arrow(tmp_path):
    assert execute(tmp_path, NOON, Bucket()) == run.FRAMES
    data = read(tmp_path)
    assert data["image_utc"] == "2026-12-22T22:00:00Z"
    assert data["bounds"] == {"west": -76.0, "south": -56.0, "east": -47.0, "north": -20.0}
    assert set(data["margins_km"]) == {"30", "60"}
    assert len(data["frames"]) == run.FRAMES
    assert all((tmp_path / "data" / f["url"]).exists() for f in data["frames"])
    (cell,) = data["cells"]
    assert cell["bearing_deg"] == pytest.approx(90, abs=3)
    assert cell["speed_kmh"] == pytest.approx(28.5, abs=2)


def test_running_twice_on_the_same_image_changes_no_byte(tmp_path):
    execute(tmp_path, NOON, Bucket())
    before = snapshot(tmp_path)
    again = Bucket()
    assert execute(tmp_path, NOON + timedelta(minutes=5), again) == 0
    assert again.downloads == 0
    assert snapshot(tmp_path) == before


def test_a_late_run_catches_up_keeps_the_id_and_drops_old_frames(tmp_path):
    execute(tmp_path, NOON, Bucket())
    first_id = read(tmp_path)["cells"][0]["id"]
    assert execute(tmp_path, NOON + timedelta(minutes=30), Bucket()) == 3
    data = read(tmp_path)
    assert data["cells"][0]["id"] == first_id
    files = sorted(p.name for p in (tmp_path / "data" / "frames").iterdir())
    assert files == sorted(f[name].split("/")[1] for f in data["frames"] for name in run.PICTURES)
    assert len(files) == len(run.PICTURES) * run.FRAMES


def test_one_broken_image_does_not_stop_the_run(tmp_path):
    execute(tmp_path, NOON, Bucket())
    assert execute(tmp_path, NOON + timedelta(minutes=20), Bucket(broken=[10])) == 1
    assert read(tmp_path)["image_utc"] == "2026-12-22T22:20:00Z"


def test_a_run_with_only_incomplete_images_goes_on_with_the_last_result(tmp_path):
    # It must not fail: the alerts are published after it.
    execute(tmp_path, NOON, Bucket())
    before = snapshot(tmp_path)
    bucket = Bucket()

    def holed(key):
        raise goes.IncompleteImage("5% of the image is missing")

    bucket.download = holed
    assert execute(tmp_path, NOON + timedelta(minutes=10), bucket) == 0
    assert snapshot(tmp_path) == before


def test_a_run_without_any_readable_image_fails_and_keeps_the_last_result(tmp_path):
    execute(tmp_path, NOON, Bucket())
    before = snapshot(tmp_path)
    with pytest.raises(goes.SatelliteError):
        execute(tmp_path, NOON + timedelta(minutes=10), Bucket(broken=[10]))
    assert snapshot(tmp_path) == before


def test_damaged_previous_data_starts_from_zero(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "cells.json").write_text("{", "utf-8")
    assert execute(tmp_path, NOON, Bucket()) == run.FRAMES


def test_data_worked_out_in_an_earlier_way_is_not_mixed_with_the_new_one(tmp_path):
    execute(tmp_path, NOON, Bucket())
    path = tmp_path / "data" / "cells.json"
    old = json.loads(path.read_text("utf-8"))
    del old["method"]
    path.write_text(json.dumps(old), "utf-8")
    assert execute(tmp_path, NOON, Bucket()) == run.FRAMES


def test_pictures_of_another_area_are_not_shown_stretched_over_the_new_one(tmp_path):
    execute(tmp_path, NOON, Bucket())
    old = read(tmp_path)
    old["bounds"]["east"] = -52.0
    (tmp_path / "data" / "cells.json").write_text(json.dumps(old), "utf-8")
    assert execute(tmp_path, NOON, Bucket()) == run.FRAMES


def test_after_a_long_outage_the_old_pictures_are_not_shown_as_the_last_two_hours(tmp_path):
    execute(tmp_path, NOON - timedelta(minutes=60), Bucket())
    late = NOON + timedelta(minutes=170)
    bucket = Bucket()
    run.run(
        tmp_path,
        late,
        list_keys=lambda start, end: bucket.keys(start, end)[-3:],
        download=bucket.download,
        flashes=lightning,
        airports=lambda _: [],
        heights=high,
        ceiling=ceiling,
        covers=clear,
        winds=windless,
        fresh=quiet,
        around=bucket.download,
        around_covers=clear,
    )
    times = [f["utc"] for f in read(tmp_path)["frames"]]
    assert times == ["2026-12-23T00:30:00Z", "2026-12-23T00:40:00Z", "2026-12-23T00:50:00Z"]


def test_starting_from_zero_never_repeats_an_id(tmp_path):
    # An open page follows its chosen cell by id: a new cell must not take the name of an old one.
    first, second = tmp_path / "a", tmp_path / "b"
    execute(first, NOON, Bucket())
    execute(second, NOON + timedelta(minutes=10), Bucket())
    assert read(first)["cells"][0]["id"] != read(second)["cells"][0]["id"]


def test_restore_brings_back_the_published_data(tmp_path):
    published, fresh = tmp_path / "a", tmp_path / "b"
    execute(published, NOON, Bucket())
    run.restore(published.as_uri(), fresh)
    assert snapshot(fresh) == snapshot(published)


def test_restore_without_a_published_site_starts_from_zero(tmp_path):
    run.restore((tmp_path / "nothing").as_uri(), tmp_path / "b")
    assert not (tmp_path / "b" / "data" / "cells.json").exists()


def test_restore_goes_on_without_an_older_picture_that_is_gone(tmp_path):
    published, fresh = tmp_path / "a", tmp_path / "b"
    execute(published, NOON, Bucket())
    (published / "data" / "alerts.json").write_text('{"alerts":[]}', "utf-8")
    before = read(published)
    gone, clouds = before["frames"][0]["url"], before["frames"][1]["clouds"]
    (published / "data" / gone).unlink()
    (published / "data" / clouds).unlink()
    run.restore(published.as_uri(), fresh)
    after = read(fresh)
    assert [f["utc"] for f in after["frames"]] == [f["utc"] for f in before["frames"][1:]]
    assert after["frames"][0]["clouds"] is None
    assert after["cells"] == before["cells"]
    assert (fresh / "data" / "alerts.json").exists()


def test_restore_gives_up_on_a_site_that_is_down(tmp_path):
    published, fresh = tmp_path / "a", tmp_path / "b"
    execute(published, NOON, Bucket())
    for frame in read(published)["frames"][: run.MOST_LOST + 1]:
        (published / "data" / frame["url"]).unlink()
    run.restore(published.as_uri(), fresh)
    assert not (fresh / "data" / "cells.json").exists()


def test_restore_without_the_latest_picture_draws_again_and_keeps_the_alerts(tmp_path):
    published, fresh = tmp_path / "a", tmp_path / "b"
    execute(published, NOON, Bucket())
    (published / "data" / "alerts.json").write_text('{"alerts":[]}', "utf-8")
    (published / "data" / read(published)["frames"][-1]["url"]).unlink()
    run.restore(published.as_uri(), fresh)
    assert not (fresh / "data" / "cells.json").exists()
    assert (fresh / "data" / "alerts.json").exists()


@pytest.mark.parametrize("name", run.PICTURES)
def test_restore_ignores_frame_names_that_leave_the_folder(tmp_path, name):
    published, fresh = tmp_path / "a", tmp_path / "b"
    execute(published, NOON, Bucket())
    data = read(published)
    data["frames"][0][name] = "../../evil.webp"
    (published / "data" / "cells.json").write_text(json.dumps(data), "utf-8")
    run.restore(published.as_uri(), fresh)
    assert not (fresh / "data" / "cells.json").exists()


def test_no_data_at_all_is_a_failure_so_an_empty_page_is_never_published(tmp_path):
    with pytest.raises(goes.SatelliteError, match="no data"):
        run.run(tmp_path, NOON, list_keys=lambda start, end: [], download=Bucket().download)


@pytest.mark.parametrize(
    "change",
    [
        {"image_utc": "2099-01-01T00:00:00Z"},  # would stop the updates for good
        {"image_utc": "2026-12-22T21:50:00"},  # no time zone
        {"next_id": "7"},
        {"frames": [{"utc": "2026-12-22T21:50:00Z", "url": "../../evil.webp"}]},
        {"frames": [{"utc": "2026-12-22T21:50:00Z", "url": "frames/20261222T2150Z.webp", "clouds": "/x"}]},
    ],
)
def test_previous_data_that_cannot_be_true_starts_from_zero(tmp_path, change):
    execute(tmp_path, NOON - timedelta(minutes=10), Bucket())
    path = tmp_path / "data" / "cells.json"
    path.write_text(json.dumps(read(tmp_path) | change), "utf-8")
    assert execute(tmp_path, NOON, Bucket()) == run.FRAMES
    assert read(tmp_path)["image_utc"] == "2026-12-22T22:00:00Z"


def test_the_flashes_of_each_cell_and_those_far_from_all_of_them(tmp_path):
    execute(tmp_path, NOON, Bucket())
    data = read(tmp_path)
    assert (data["cells"][0]["flashes"], data["flashes_outside"]) == (3, 1)


def test_without_lightning_data_the_map_goes_on_and_says_there_is_none(tmp_path):
    def broken(end):
        raise goes.SatelliteError("no lightning")

    assert execute(tmp_path, NOON, Bucket(), flashes=broken) == run.FRAMES
    data = read(tmp_path)
    assert data["cells"][0]["flashes"] is None
    assert data["flashes_outside"] is None


def airport(code, lat, lon, turn=None, view=None, taf=None):
    return {"code": code, "name": code, "lat": lat, "lon": lon, "turn": turn, "view": view, "taf": taf}


TURN = {"from_deg": 140, "to_deg": 270, "from_utc": "2026-12-22T21:00:00Z", "to_utc": "2026-12-22T21:35:00Z"}


def with_airports(out, now, airports):
    bucket, reports = Bucket(), lambda _: airports
    sources = bucket.keys, bucket.download, lightning, reports, high, ceiling, clear, windless, quiet
    return run.run(out, now, *sources, bucket.download, clear)


def test_only_the_airports_near_a_cell_are_published(tmp_path):
    with_airports(tmp_path, NOON, [airport("SACO", -31.32, -64.21), airport("SAWH", -54.8, -68.3)])
    data = read(tmp_path)
    assert [a["code"] for a in data["airports"]] == ["SACO"]
    assert data["cells"][0]["airports"] == ["SACO"]
    assert data["cells"][0]["area"]


def test_an_airport_with_low_visibility_is_published_far_from_the_cells_too(tmp_path):
    fog = {"cause": "fog", "m": 300}
    with_airports(tmp_path, NOON, [airport("SACO", -31.32, -64.21), airport("SAWH", -54.8, -68.3, view=fog)])
    data = read(tmp_path)
    assert [(a["code"], a["view"]) for a in data["airports"]] == [("SACO", None), ("SAWH", fog)]
    assert data["cells"][0]["airports"] == ["SACO"]


def test_an_airport_that_expects_a_storm_is_published_before_there_is_any_cell(tmp_path):
    expected, calm = ({"raw": "TAF", "changes": [], "storm": storm} for storm in (True, False))
    with_airports(
        tmp_path, NOON, [airport("SAWH", -54.8, -68.3, taf=expected), airport("SAWE", -53.8, -67.7, taf=calm)]
    )
    assert [a["code"] for a in read(tmp_path)["airports"]] == ["SAWH"]


def test_without_airport_data_the_map_goes_on_and_says_so(tmp_path):
    with_airports(tmp_path, NOON, None)
    assert read(tmp_path)["airports"] is None


def test_turns_are_kept_once_with_the_movement_of_the_cell_and_do_not_move_the_arrow(tmp_path):
    with_airports(tmp_path, NOON, [airport("SACO", -31.32, -64.21, TURN)])
    with_airports(tmp_path, NOON + timedelta(minutes=10), [airport("SACO", -31.32, -64.21, TURN)])
    cell = read(tmp_path)["cells"][0]
    (kept,) = json.loads((tmp_path / "data" / "turns.json").read_text("utf-8"))
    assert kept == {"airport": "SACO", "cell": cell["id"], **TURN, "bearing_deg": pytest.approx(90, abs=3),
                    "speed_kmh": pytest.approx(28.5, abs=2), "image_utc": "2026-12-22T22:00:00Z"}  # fmt: skip
    with_airports(tmp_path / "calm", NOON + timedelta(minutes=10), [])
    calm = read(tmp_path / "calm")["cells"][0]
    assert calm["bearing_deg"] == pytest.approx(cell["bearing_deg"], abs=1)


def test_restore_brings_back_the_alerts(tmp_path):
    execute(tmp_path / "site", NOON, Bucket())
    (tmp_path / "site" / "data" / "alerts.json").write_text('{"alerts":[]}', "utf-8")
    run.restore((tmp_path / "site").as_uri(), tmp_path / "new")
    assert snapshot(tmp_path / "new") == snapshot(tmp_path / "site")


def test_restore_brings_back_the_turns(tmp_path):
    with_airports(tmp_path / "site", NOON, [airport("SACO", -31.32, -64.21, TURN)])
    run.restore((tmp_path / "site").as_uri(), tmp_path / "new")
    assert snapshot(tmp_path / "new") == snapshot(tmp_path / "site")


def test_a_new_page_never_runs_the_files_a_browser_kept(tmp_path):
    site = tmp_path / "site"
    shutil.copytree(run.SITE, site)
    run.publish_site(tmp_path / "first", site)
    html = (tmp_path / "first" / "index.html").read_text("utf-8")
    version = re.search(r'src="app\.js\?v=([0-9a-f]{8})"', html).group(1)
    assert f'href="style.css?v={version}"' in html
    for page, names in {"app.js": ["airports", "geo", "mapstyle"], "airports.js": ["geo"]}.items():
        code = (tmp_path / "first" / page).read_text("utf-8")
        for name in names:
            assert f"'./{name}.js?v={version}'" in code
    assert "'./vendor/maplibre-gl.mjs'" in (tmp_path / "first" / "app.js").read_text("utf-8")

    with (site / "style.css").open("a", encoding="utf-8") as style:
        style.write("/* a change */\n")
    run.publish_site(tmp_path / "second", site)
    assert f"v={version}" not in (tmp_path / "second" / "index.html").read_text("utf-8")


def test_the_height_is_published_and_the_map_goes_on_without_it(tmp_path):
    def broken(_):
        raise goes.SatelliteError("no field")

    execute(tmp_path, NOON, Bucket())
    assert read(tmp_path)["cells"][0]["height_km"] == 14.0
    assert read(tmp_path)["scale_km"] == [[-30.0, 12.1, 13.3, 14.4]]
    execute(tmp_path, NOON + timedelta(minutes=10), Bucket(), heights=broken)
    after = read(tmp_path)
    assert after["cells"][0]["height_km"] is None and after["scale_km"] == []
    assert [point[8] for point in after["cells"][0]["track"][-2:]] == [14.0, None]  # each image has its own


def test_each_frame_has_the_outline_of_its_own_cores(tmp_path):
    def crowded(end):
        return np.repeat(lightning(end), 100, axis=0)

    execute(tmp_path, NOON, Bucket(), flashes=crowded)
    frames = read(tmp_path)["frames"]
    assert [len(f["cores"]) for f in frames] == [1] * run.FRAMES  # the other place is outside the image
    assert frames[0]["cores"] != frames[-1]["cores"]  # the cell moves


def crowds(end):
    """A storm of 200 flashes that moves with the cell."""
    minutes = (end - NOON) / timedelta(minutes=1)
    return np.random.default_rng(1).normal((-31.4, -64.2 + minutes * 0.005), 0.05, (200, 2))


def test_each_core_and_each_cell_with_lightning_has_a_motion(tmp_path):
    for now in (NOON, NOON + timedelta(minutes=10)):
        execute(tmp_path, now, Bucket(), flashes=crowds)
        data = read(tmp_path)
        assert len(data["cores"]) == len(data["frames"][-1]["cores"]) == 1
        for found in (*data["cores"], *data["cells"]):
            assert found["bearing_deg"] == pytest.approx(90, abs=10)
            assert found["speed_kmh"] == pytest.approx(28.5, abs=4)


def test_the_flashes_of_each_image_are_read_only_once(tmp_path):
    asked = []

    def counted(end):
        asked.append(end)
        return crowds(end)

    execute(tmp_path, NOON, Bucket(), flashes=counted)
    assert len(asked) == len(set(asked)) == run.FRAMES + 3  # and those of the half hour before the first one


def test_a_storm_of_the_first_image_goes_with_the_wind(tmp_path):
    def born(end):
        return crowds(end) if end >= NOON else np.empty((0, 2))

    def south(utc):
        return np.stack([np.zeros((181, 360)), np.full((181, 360), -40.0)])

    execute(tmp_path, NOON, Bucket(), flashes=born, winds=south)
    (core,) = read(tmp_path)["cores"]
    assert (core["speed_kmh"], core["bearing_deg"]) == (40, 180)


def test_without_the_wind_or_any_flash_before_the_motion_of_a_core_is_unknown(tmp_path):
    def born(end):
        return crowds(end) if end >= NOON else np.empty((0, 2))

    execute(tmp_path, NOON, Bucket(), flashes=born)
    assert read(tmp_path)["cores"] == [{"speed_kmh": None, "bearing_deg": None}]


def test_without_lightning_data_the_cores_are_unknown(tmp_path):
    def broken(_):
        raise goes.SatelliteError("no lightning")

    execute(tmp_path, NOON, Bucket(), flashes=broken)
    assert read(tmp_path)["frames"][-1]["cores"] is None
    assert read(tmp_path)["lightning"] is None


def test_all_the_lightning_of_the_latest_image_is_published_with_its_course(tmp_path):
    execute(tmp_path, NOON, Bucket(), flashes=crowds)
    lightning = read(tmp_path)["lightning"]
    assert sum(count for _, _, count, _, _ in lightning) == 200
    for lon, lat, _, east, north in lightning:
        assert (lon, lat) == (pytest.approx(-64.2, abs=0.3), pytest.approx(-31.4, abs=0.3))
        assert (east, north) == (pytest.approx(28.5, abs=5), pytest.approx(0, abs=5))


def test_the_latest_flashes_are_published_by_place_with_their_time(tmp_path):
    def latest(now):
        return np.array([[-31.401, -64.202], [-31.399, -64.198], [-33.0, -61.0]]), now - timedelta(minutes=1)

    execute(tmp_path, NOON + timedelta(minutes=12), Bucket(), latest=latest)
    recent = read(tmp_path)["recent"]
    assert recent == {"utc": "2026-12-22T22:11:00Z", "places": [[-61.0, -33.0, 1], [-64.2, -31.4, 2]]}


def test_the_map_goes_on_without_the_latest_flashes(tmp_path):
    def broken(_):
        raise goes.SatelliteError("no lightning")

    assert execute(tmp_path, NOON, Bucket(), latest=broken) == run.FRAMES
    assert read(tmp_path)["recent"] is None


def test_the_tropopause_is_published_and_the_map_goes_on_without_it(tmp_path):
    def broken(utc):
        raise goes.SatelliteError("no run of the model")

    execute(tmp_path, NOON, Bucket())
    (cell,) = read(tmp_path)["cells"]
    assert (cell["level"], cell["tropopause_c"]) == ("intense", -66.0)
    execute(tmp_path, NOON + timedelta(minutes=10), Bucket(), tropopause=broken)
    (cell,) = read(tmp_path)["cells"]
    assert cell["level"] == "strong" and cell["tropopause_c"] < -68  # the usual one of December


def test_a_storm_at_sea_is_not_published_and_its_flashes_are_not_counted_apart(tmp_path):
    class Coast(Bucket):
        def download(self, key):
            centre = (-38.0, -57.5)
            return image([(-38.5, -55.5, 10, -65), (-37.5, -59.0, 10, -65)], centre=centre)

    def flashes(end):
        return np.array([(-38.5, -55.5)] * 7 + [(-37.5, -59.0)] * 2)

    execute(tmp_path, NOON, Coast(), flashes)
    data = read(tmp_path)
    assert [(c["lon"] < -57, c["flashes"]) for c in data["cells"]] == [(True, 2)]
    assert data["flashes_outside"] == 0


def test_without_the_clouds_the_map_goes_on_and_that_image_has_none(tmp_path):
    def broken(_):
        raise goes.SatelliteError("no field")

    execute(tmp_path, NOON, Bucket())
    execute(tmp_path, NOON + timedelta(minutes=10), Bucket(), covers=broken)
    *before, last = [f["clouds"] for f in read(tmp_path)["frames"]]
    assert last is None and all((tmp_path / "data" / url).exists() for url in before)
    run.restore(tmp_path.as_uri(), tmp_path / "new")
    assert snapshot(tmp_path / "new")["data/cells.json"] == snapshot(tmp_path)["data/cells.json"]


def test_the_images_published_before_there_were_clouds_are_kept(tmp_path):
    execute(tmp_path, NOON, Bucket())
    data = read(tmp_path)
    for frame in data["frames"]:
        (tmp_path / "data" / frame.pop("clouds")).unlink()
    (tmp_path / "data" / "cells.json").write_text(json.dumps(data), "utf-8")
    run.restore(tmp_path.as_uri(), tmp_path / "new")
    assert execute(tmp_path / "new", NOON + timedelta(minutes=10), Bucket()) == 1
    frames = read(tmp_path / "new")["frames"]
    assert len(frames) == run.FRAMES and [bool(f.get("clouds")) for f in frames] == [False] * 11 + [True]


def no_wide(key):
    raise goes.SatelliteError("less than half of it")


def test_each_frame_has_its_wide_pictures_and_the_page_knows_their_place(tmp_path):
    execute(tmp_path, NOON, Bucket())
    data = read(tmp_path)
    assert data["wide_bounds"] == {"west": -105.0, "south": -70.0, "east": -18.0, "north": 13.0}
    assert all((tmp_path / "data" / f[k]).exists() for f in data["frames"] for k in ("wide", "wide_clouds"))


def test_without_the_wide_pictures_the_map_is_the_same_as_before(tmp_path):
    execute(tmp_path / "with", NOON, Bucket())
    execute(tmp_path / "without", NOON, Bucket(), around=no_wide)
    whole, without = read(tmp_path / "with"), read(tmp_path / "without")
    assert {f[k] for f in without["frames"] for k in ("wide", "wide_clouds")} == {None}
    for data in (whole, without):
        for frame in data["frames"]:
            del frame["wide"], frame["wide_clouds"]
    assert whole == without
    ours, theirs = snapshot(tmp_path / "without"), snapshot(tmp_path / "with")
    del ours["data/cells.json"]
    assert ours.items() <= theirs.items()


def test_the_images_published_before_there_were_wide_pictures_are_kept(tmp_path):
    execute(tmp_path, NOON, Bucket())
    path = tmp_path / "data" / "cells.json"
    data = json.loads(path.read_text("utf-8"))
    del data["wide_bounds"]
    for frame in data["frames"]:
        del frame["wide"], frame["wide_clouds"]
    path.write_text(json.dumps(data), "utf-8")
    execute(tmp_path, NOON + timedelta(minutes=10), Bucket())
    assert [bool(f.get("wide")) for f in read(tmp_path)["frames"]] == [False] * 11 + [True]


def test_wide_pictures_of_another_area_are_not_shown_stretched_over_the_new_one(tmp_path):
    execute(tmp_path, NOON, Bucket())
    path = tmp_path / "data" / "cells.json"
    data = json.loads(path.read_text("utf-8"))
    data["wide_bounds"]["west"] = -90.0
    path.write_text(json.dumps(data), "utf-8")
    execute(tmp_path, NOON + timedelta(minutes=10), Bucket())
    frames = read(tmp_path)["frames"]
    assert len(frames) == run.FRAMES and [bool(f.get("wide")) for f in frames] == [False] * 11 + [True]
    assert len(list((tmp_path / "data" / "frames").iterdir())) == 2 * run.FRAMES + 2


def test_the_old_address_tells_the_new_one_and_keeps_the_data(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "cells.json").write_text("{}")
    run.publish_site(tmp_path, run.MOVED)
    page = (tmp_path / "index.html").read_text("utf-8")
    assert 'content="6; url=https://yunque-ar.pages.dev/"' in page
    assert '<a href="https://yunque-ar.pages.dev/">' in page
    assert (tmp_path / "data" / "cells.json").exists() and not (tmp_path / "app.js").exists()
