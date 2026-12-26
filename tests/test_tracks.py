"""Matching of cells between images, speed, bearing and trend."""

from datetime import timedelta

import pytest

from tests.helpers import T0
from yunque import tracks
from yunque.cells import Cell


def cell(lat, lon, top=-65.0):
    return Cell(level="strong", lat=lat, lon=lon, area_km2=1000, top_c=top)


def follow(*frames):
    """Runs the tracker over (minutes, cells) frames and returns the last state."""
    state = tracks.EMPTY
    for minutes, found in frames:
        state = tracks.update(state, found, T0 + timedelta(minutes=minutes))
    return state


def test_a_cell_seen_once_has_no_arrow_and_no_trend():
    (only,) = follow((0, [cell(-31, -64)])).tracks
    assert only.speed_kmh is None and only.bearing_deg is None and only.trend is None


def test_no_arrow_until_the_third_image():
    # 2026-12-23, 01:10 in Argentina: two small cells seen twice pointed north while the storms went east.
    path = [(0, [cell(-31, -64)]), (10, [cell(-30.8, -64)]), (20, [cell(-30.6, -64)])]
    (second,) = follow(*path[:2]).tracks
    assert second.speed_kmh is None and second.bearing_deg is None
    assert second.trend == "steady"
    (third,) = follow(*path).tracks
    assert third.bearing_deg == pytest.approx(0, abs=0.5)


def test_known_speed_and_bearing_to_the_east():
    # 0.1 degrees of longitude at 31 S are 9.53 km; every 10 min that is 57 km/h.
    state = follow(*[(10 * i, [cell(-31, -64 + 0.1 * i)]) for i in range(4)])
    (moving,) = state.tracks
    assert moving.id == "c0001"
    assert moving.speed_kmh == pytest.approx(57.2, abs=0.5)
    assert moving.bearing_deg == pytest.approx(90, abs=0.5)


def test_known_bearing_to_the_south():
    state = follow(*[(10 * i, [cell(-31 - 0.1 * i, -64)]) for i in range(3)])
    assert state.tracks[0].bearing_deg == pytest.approx(180, abs=0.5)


def test_a_missing_image_keeps_the_cell_and_its_speed():
    state = follow((0, [cell(-31, -64)]), (10, [cell(-31, -63.9)]), (30, [cell(-31, -63.7)]))
    assert state.tracks[0].id == "c0001"
    assert state.tracks[0].speed_kmh == pytest.approx(57.2, abs=0.5)


def test_after_a_long_gap_cells_start_again():
    state = follow((0, [cell(-31, -64)]), (90, [cell(-31, -64)]))
    assert state.tracks[0].id == "c0002"
    assert state.tracks[0].speed_kmh is None


def test_a_split_keeps_the_id_on_the_nearest_part_only():
    state = follow((0, [cell(-31, -64)]), (10, [cell(-31.15, -64), cell(-31, -63.95)]))
    assert {t.id: t.cell.lon for t in state.tracks} == {"c0001": -63.95, "c0002": -64}


def test_a_cell_out_of_reach_is_a_new_cell():
    state = follow((0, [cell(-31, -64)]), (10, [cell(-33, -64)]))
    assert [t.id for t in state.tracks] == ["c0002"]


@pytest.mark.parametrize(
    ("change", "trend"), [(-3, "cooling"), (-1, "steady"), (1, "steady"), (3, "warming")]
)
def test_trend_follows_the_temperature_of_the_top(change, trend):
    state = follow((0, [cell(-31, -64, -60)]), (10, [cell(-31, -64, -60 + change)]))
    assert state.tracks[0].trend == trend


def test_the_same_image_twice_changes_nothing():
    first = follow((0, [cell(-31, -64)]), (10, [cell(-31, -63.9)]))
    assert tracks.update(first, [cell(-31, -63.9)], T0 + timedelta(minutes=10)) == first


def test_the_path_covers_every_picture_but_the_speed_only_the_last_hour():
    path = [(10 * i, [cell(-31, -64 + 0.1 * i)]) for i in range(7)]  # one hour to the east
    path += [(60 + 10 * i, [cell(-31 + 0.1 * i, -63.4)]) for i in range(1, 7)]  # one hour to the north
    (turned,) = follow(*path).tracks
    assert len(turned.points) == 13
    assert turned.bearing_deg == pytest.approx(0, abs=0.5)


def test_state_survives_the_published_json():
    state = follow((0, [cell(-31, -64)]), (10, [cell(-31, -63.9)]))
    assert tracks.from_json(tracks.to_json(state)) == state


def test_a_merge_that_moves_the_centre_does_not_turn_the_arrow():
    # 2026-12-22, 19:40 in Argentina: the Córdoba cell absorbed one to its south, the centre jumped 17 km
    # and the arrow turned from east to southeast, although the storm kept going east.
    path = [(-31, -64 + 0.1 * i) for i in range(5)] + [(-31.15, -63.55)]
    state = follow(*[(10 * i, [cell(*place)]) for i, place in enumerate(path)])
    (moving,) = state.tracks
    assert moving.bearing_deg == pytest.approx(90, abs=3)
    assert moving.speed_kmh == pytest.approx(57.2, abs=3)


def two_tops(lon, first, second):
    return Cell("intense", -31, lon, 50000, -80, peaks=((-31 + first, lon), (-31 + second, lon)))


def test_the_point_stays_on_the_same_top_while_another_is_almost_as_cold():
    # A large storm has several towers: the coldest one changes from image to image without any real movement.
    state = follow(
        (0, [two_tops(-64, 0.5, -0.5)]),
        (10, [two_tops(-63.9, -0.5, 0.5)]),
        (20, [two_tops(-63.8, -0.5, 0.5)]),
    )
    assert [p.spot for p in state.tracks[0].points] == [(-30.5, -64), (-30.5, -63.9), (-30.5, -63.8)]
    assert state.tracks[0].bearing_deg == pytest.approx(90, abs=0.5)


def test_the_published_position_is_the_top():
    state = follow((0, [two_tops(-64, 0.5, -0.5)]))
    (published,) = tracks.to_json(state)["cells"]
    assert (published["lat"], published["lon"]) == (-30.5, -64)
    assert "peaks" not in published
    assert tracks.from_json(tracks.to_json(state)).tracks[0].points == state.tracks[0].points


def storm(flashes):
    return Cell("strong", -31, -64, 5000, -65, flashes=flashes)


@pytest.mark.parametrize(
    ("before", "now", "trend"),
    [(100, 200, "rising"), (200, 100, "falling"), (100, 105, "steady"), (0, 3, "steady"), (0, 60, "rising")],
)
def test_flashes_are_compared_with_the_ten_minutes_before(before, now, trend):
    state = follow((0, [storm(before)]), (10, [storm(now)]))
    assert state.tracks[0].flash_trend == trend


@pytest.mark.parametrize(("before", "now", "minutes"), [(None, 200, 10), (100, None, 10), (100, 200, 20)])
def test_no_flash_trend_without_both_counts_or_after_a_missing_image(before, now, minutes):
    state = follow((0, [storm(before)]), (minutes, [storm(now)]))
    assert state.tracks[0].flash_trend is None


def test_the_flashes_of_every_image_are_kept_and_published():
    state = follow((0, [storm(100)]), (10, [storm(200)]))
    data = tracks.to_json(state)
    (published,) = data["cells"]
    assert (published["flashes"], published["flash_trend"]) == (200, "rising")
    assert [p[6] for p in published["track"]] == [100, 200]
    assert tracks.from_json(data).tracks[0].points == state.tracks[0].points


def test_a_storm_that_goes_to_sea_takes_its_name_with_it():
    def at(lon, at_sea=False):
        return Cell("strong", -37.5, lon, 1000, -65.0, at_sea=at_sea)

    state = follow((0, [at(-57.85)]), (10, [at(-57.70, at_sea=True), at(-58.08)]))
    assert [(t.id, t.cell.lon) for t in state.tracks] == [("c0002", -58.08)]


def electric(lon, *crowds, centre=None):
    """A cell whose top is in its centre and whose lightning crowds in other places."""
    lon_centre = lon if centre is None else centre
    return Cell("strong", -31, lon_centre, 5000, -65, peaks=((-31, lon_centre),), flashes=90, crowds=crowds)


def test_the_point_is_where_the_lightning_crowds_and_without_a_crowd_the_top():
    state = follow((0, [electric(-64, (-31.2, -64.6))]), (10, [electric(-64)]))
    assert [(p.spot, p.electric) for p in state.tracks[0].points] == [
        ((-31.2, -64.6), True),
        ((-31, -64), False),
    ]
    (published,) = tracks.to_json(follow((0, [electric(-64, (-31.2, -64.6))])))["cells"]
    assert (published["lat"], published["lon"]) == (-31.2, -64.6)
    assert "crowds" not in published
    assert tracks.from_json(tracks.to_json(state)).tracks[0].points == state.tracks[0].points


def test_the_point_stays_with_its_crowd_while_another_one_is_a_little_larger():
    state = follow(
        (0, [electric(-64, (-30.5, -64), (-31.5, -64))]),
        (10, [electric(-63.9, (-31.5, -63.9), (-30.5, -63.9))]),
    )
    assert state.tracks[0].points[-1].spot == (-30.5, -63.9)


def test_the_arrow_is_between_the_motion_of_the_cloud_and_that_of_its_lightning():
    # The wind carries the top of the cloud ahead of the storm: here twice as fast.
    frames = [(10 * i, [electric(0, (-31, -65 + 0.1 * i), centre=-64 + 0.2 * i)]) for i in range(4)]
    (moving,) = follow(*frames).tracks
    assert moving.speed_kmh == pytest.approx(57.2 * 1.5, abs=1)
    assert moving.bearing_deg == pytest.approx(90, abs=0.5)
    few = [(m, [cell if m > 10 else electric(-64 + 0.02 * m)]) for m, (cell,) in frames]
    assert follow(*few).tracks[0].speed_kmh > 80  # with two crowds only the cloud counts


def test_a_cell_with_lightning_goes_where_its_storm_goes_from_its_first_image():
    def east(lat, lon):
        return 60.0, 0.0

    state = tracks.update(tracks.EMPTY, [electric(-64, (-31, -64)), electric(-60)], T0, east)
    assert [(t.speed_kmh, t.bearing_deg) for t in state.tracks] == [(60, 90), (None, None)]


def test_two_storms_that_join_do_not_turn_the_arrow():
    # 2026-12-25, near Cordoba: when clouds joined, the largest storm lost its arrow.
    def east(lat, lon):
        return 60.0, 0.0

    state = tracks.EMPTY
    for i, centre in enumerate((-64, -63.9, -62.0)):
        state = tracks.update(
            state, [electric(0, (-31, -64 + 0.1 * i), centre=centre)], T0 + timedelta(minutes=10 * i), east
        )
    (joined,) = state.tracks
    assert (joined.id, joined.speed_kmh, joined.bearing_deg) == ("c0002", 60, 90)


def test_when_nobody_knows_where_a_storm_goes_its_own_steps_tell_it():
    state = tracks.EMPTY
    for i in range(3):
        lon = -64 + 0.1 * i
        found = [electric(lon, (-31, lon))]
        state = tracks.update(state, found, T0 + timedelta(minutes=10 * i), lambda lat, lon: None)
    assert state.tracks[0].speed_kmh == pytest.approx(57.2, abs=0.5)
