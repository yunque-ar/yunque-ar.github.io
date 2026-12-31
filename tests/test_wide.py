"""The picture around the map area."""

import io
from datetime import UTC, datetime

import numpy as np
import pytest
from PIL import Image as Picture

from tests.helpers import image
from tests.test_goes import fake_file
from yunque import goes, render, wide

Y, X = np.linspace(0.05, -0.151, 1600), np.linspace(-0.1, 0.151, 2000)


def everywhere(top_c):
    return goes.Image(None, np.full((len(Y), len(X)), top_c, "f4"), Y, X)


def drawn(webp):
    return np.asarray(Picture.open(io.BytesIO(webp)).convert("RGBA"))


def pixel(picture, lat, lon):
    lats, lons = render._centres(*wide.SHEET)
    return picture[np.abs(lats - lat).argmin(), np.abs(lons - lon).argmin()]


def test_a_phone_can_draw_it_and_it_holds_the_map_area():
    assert max(wide.SHEET.width, wide.SHEET.height) <= 4096
    assert wide.AREA.west < goes.WEST and wide.AREA.east > goes.EAST
    assert wide.AREA.south < goes.SOUTH and wide.AREA.north > goes.NORTH


def test_the_map_area_is_left_to_its_own_picture_and_both_meet_with_no_gap():
    picture = drawn(render.frame(everywhere(-45.0), wide.SHEET))
    assert picture.shape == (wide.SHEET.height, wide.SHEET.width, 4)
    assert pixel(picture, -34, -60)[3] <= 1  # the 128 colours round it
    for lat, lon in ((-3, -60), (-34, -90), (-34, -30), (-63, -60)):
        assert pixel(picture, lat, lon)[3] > 180
    lone = 0.93  # the opacity of a storm
    own = render._fade(np.full((render.HEIGHT, render.WIDTH), lone))
    across = render._fade(np.full((wide.SHEET.height, wide.SHEET.width), lone), wide.SHEET)
    lats, lons = render._centres(*wide.SHEET)
    row = np.abs(lats + 34).argmin()
    middle = own[own.shape[0] // 2]
    at = (lons - goes.WEST) / (goes.EAST - goes.WEST) * render.WIDTH - 0.5
    over = np.interp(at, np.arange(render.WIDTH), middle, left=0, right=0)
    both = 1 - (1 - 0.9 * over) * (1 - 0.9 * across[row])  # the page draws one over the other, not whole
    inland = np.abs(lons + 61.5) < 30
    assert both[inland] == pytest.approx(0.9 * lone, abs=0.03)


def test_the_cold_of_antarctica_is_never_drawn_as_a_storm():
    image = everywhere(-75.0)
    picture = drawn(render.frame(goes.Image(None, wide._greyed(image), Y, X), wide.SHEET))
    storm, ice = pixel(picture, -5, -60)[:3].astype(int), pixel(picture, -63, -60)[:3].astype(int)
    assert np.ptp(storm) > 50 > 30 > np.ptp(ice)


def test_a_file_is_downloaded_once_for_the_two_pictures(monkeypatch):
    content, asked = fake_file().getvalue(), []
    goes.file.cache_clear()
    key = "ABI-L2-CMIPF/x_s20263562250000"

    class Answer(io.BytesIO):
        headers = {}

    monkeypatch.setattr(goes.urllib.request, "urlopen", lambda *a, **k: asked.append(1) or Answer(content))
    near, far = goes.download(key), wide.read(key)
    goes.file.cache_clear()
    assert len(asked) == 1
    assert near.utc == far.utc == datetime(2026, 12, 22, 22, 50, tzinfo=UTC)
    assert far.top_c.shape > near.top_c.shape


def test_a_storm_is_in_the_same_place_in_the_two_pictures():
    storm = image([(-10.0, -60.0, 12, -75)], centre=(-10.0, -60.0))
    assert pixel(drawn(render.frame(storm, wide.SHEET)), -10.0, -60.0)[3] > 200
    assert pixel(drawn(render.frame(storm, wide.SHEET)), -10.0, -57.5)[3] < 20


def test_it_fades_out_before_the_place_where_the_satellite_sees_only_streaks():
    drawn_part = render._fade(np.ones((wide.SHEET.height, wide.SHEET.width)), wide.SHEET)
    lats, lons = render._centres(*wide.SHEET)

    def at(lat, lon):
        return drawn_part[np.abs(lats - lat).argmin(), np.abs(lons - lon).argmin()]

    assert at(-68, -20) == 0
    assert at(-65, -60) == at(0, -22) == at(-55, -30) == 1  # Antarctica, the Atlantic and its islands
