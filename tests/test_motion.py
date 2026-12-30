"""Where a storm is going: its lightning of the last half hour and the wind that carries it."""

import numpy as np
import pytest

from tests.helpers import T0
from yunque import gfs, goes, motion

HERE = (-31.0, -64.0)


def storm(minutes, east_kmh=0.0, north_kmh=0.0, place=HERE):
    """Some 200 flashes over 20 km, `minutes` after the storm was at its place."""
    spread = np.random.default_rng(1).normal(0, 0.08, (200, 2))
    hours = minutes / 60
    moved = (north_kmh * hours / 111.2, east_kmh * hours / 111.2 / np.cos(np.radians(place[0])))
    return np.array(place) + moved + spread


def before(**speeds):
    return [(minutes / 60, storm(-minutes, **speeds)) for minutes in motion.BACK_MIN]


def wind(east_kmh, north_kmh):
    """The same one over the whole world."""
    return np.stack([np.full((181, 360), float(kmh)) for kmh in (east_kmh, north_kmh)])


def test_the_lightning_tells_the_course_of_the_storm():
    speed, bearing = motion.polar(motion.guide(storm(0), before(east_kmh=60), None)(*HERE))
    assert speed == pytest.approx(60, abs=5)
    assert bearing == pytest.approx(90, abs=5)


def test_a_storm_that_starts_goes_with_the_wind():
    assert motion.guide(storm(0), [], wind(30, -40))(*HERE) == pytest.approx((30, -40))


def test_the_wind_and_the_lightning_count_together():
    # The lightning goes north and the wind east: the storm is expected in between, more with its lightning.
    east, north = motion.guide(storm(0), before(north_kmh=60), wind(60, 0))(*HERE)
    assert 10 < east < 30 < north < 50


def test_without_the_wind_or_any_lightning_before_nothing_is_said():
    assert motion.guide(storm(0), [], None)(*HERE) is None
    assert motion.guide(storm(0), [(1 / 6, np.empty((0, 2)))], None)(*HERE) is None


def test_two_storms_can_go_different_ways():
    other = (-33.0, -61.0)
    now = np.concatenate([storm(0), storm(0, place=other)])
    past = [
        (m / 60, np.concatenate([storm(-m, east_kmh=60), storm(-m, north_kmh=-60, place=other)]))
        for m in motion.BACK_MIN
    ]
    where = motion.guide(now, past, None)
    assert [motion.polar(where(*place))[1] for place in (HERE, other)] == [
        pytest.approx(90, abs=6),
        pytest.approx(180, abs=6),
    ]


def test_a_storm_at_the_edge_of_the_area_can_be_followed():
    corner = (goes.SOUTH + 0.2, goes.EAST - 0.2)
    assert motion.guide(storm(0, place=corner), [], wind(10, 0))(*corner) == pytest.approx((10, 0))


def test_the_wind_is_the_mean_of_two_heights_in_kilometres_per_hour(monkeypatch):
    values = {"UGRD:700 mb": 10.0, "UGRD:500 mb": 20.0, "VGRD:700 mb": -5.0, "VGRD:500 mb": -15.0}
    monkeypatch.setattr(gfs, "field", lambda name, utc, fetch: np.full((181, 360), values[name]))
    east, north = motion.steering(T0)[:, 121, 296]
    assert (east, north) == (pytest.approx(54), pytest.approx(-36))


def test_an_impossible_wind_is_not_used(monkeypatch):
    monkeypatch.setattr(gfs, "field", lambda name, utc, fetch: np.full((181, 360), 9999.0))
    with pytest.raises(goes.SatelliteError):
        motion.steering(T0)


def test_the_lightning_is_gathered_by_place_with_the_course_of_its_storm():
    flashes = np.array([[-31.01, -64.02], [-31.03, -63.98], [-33.0, -61.0]])
    rows = motion.carried(flashes, lambda lat, lon: (50.4, -10.0) if lat > -32 else None)
    assert rows == [[-61.0, -33.0, 1, 0, 0], [-64.0, -31.02, 2, 50, -10]]  # without a course it stays


def test_no_lightning_is_no_place():
    assert motion.carried(np.empty((0, 2)), lambda lat, lon: (1, 1)) == []
    assert motion.crowded(np.empty((0, 2))) == []
