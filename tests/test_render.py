"""Frame drawn for the map."""

import io
import json
import re
from pathlib import Path

import numpy as np
import pytest
from PIL import Image as Picture

from tests.helpers import image
from yunque import goes, render
from yunque.height import LIMITS_C


def pixel(picture, lat, lon):
    row, col = render.pixel_of(lat, lon)
    return picture[row, col]


def test_frame_is_aligned_with_the_map_and_transparent_where_the_sky_is_clear():
    webp = render.frame(image([(-31.4, -64.2, 12, -75)]))
    picture = np.asarray(Picture.open(io.BytesIO(webp)).convert("RGBA"))
    assert picture.shape == (render.HEIGHT, render.WIDTH, 4)
    assert pixel(picture, -31.4, -64.2)[3] > 200  # cold top
    assert pixel(picture, -31.4, -62.5)[3] < 20  # clear sky
    assert pixel(picture, -50.0, -60.0)[3] == 0  # outside the hand-made image


def test_the_corners_of_the_frame_are_the_corners_of_the_area():
    assert render.pixel_of(-20, -76) == (0, 0)
    row, col = render.pixel_of(-56, -47)
    assert (row, col) == (render.HEIGHT - 1, render.WIDTH - 1)


def test_the_south_of_brazil_is_drawn_as_sharp_as_the_rest():
    assert goes.EAST >= -47  # Parana ends at 48 west
    assert render.WIDTH / (goes.EAST - goes.WEST) == pytest.approx(1400 / 24, abs=0.05)


def test_the_page_puts_the_picture_over_the_area_that_it_draws():
    style = (Path(__file__).parent.parent / "site" / "mapstyle.js").read_text("utf-8")
    corners = json.loads(re.search(r"const AREA = (.*)", style)[1])
    west, east, south, north = goes.WEST, goes.EAST, goes.SOUTH, goes.NORTH
    assert corners == [[west, north], [east, north], [east, south], [west, south]]


def test_the_view_of_the_whole_country_takes_in_the_south_of_brazil():
    page = (Path(__file__).parent.parent / "site" / "app.js").read_text("utf-8")
    (west, south), (east, north) = json.loads(re.search(r"const COUNTRY = (\[\[.*?\]\])", page)[1])
    for lat, lon in ((-30.03, -51.23), (-27.6, -48.55), (-25.43, -49.27)):  # the three capitals
        assert west < lon < east and south < lat < north


def test_the_colours_of_a_storm_are_flat_steps():
    steps = [render.colour(np.array(t))[:, :3] for t in ((-53, -59.9), (-61, -67.9), (-69, -95))]
    assert all((step[0] == step[1]).all() for step in steps)
    assert len({tuple(step[0]) for step in steps}) == 3
    low, high = render.colour(np.array([-20, -51]))[:, :3].astype(int)
    assert np.ptp(low) < 30 > np.ptp(high) and high.sum() > low.sum()  # greys, lighter the higher


def test_the_higher_a_storm_the_darker_its_colour():
    steps = render.colour(np.array([-56, -64, -80]))[:, :3].astype(float) @ (0.2126, 0.7152, 0.0722)
    assert steps[0] > steps[1] > steps[2]


def test_the_scale_of_the_page_has_the_colours_of_the_picture():
    style = (Path(__file__).parent.parent / "site" / "style.css").read_text("utf-8")
    for name, top in zip(("low", "step-1", "step-2", "step-3"), (-41, -56, -64, -80), strict=True):
        shown = bytes.fromhex(re.search(rf"--{name}: #(\w{{6}});", style)[1])
        assert np.abs(render.colour(np.array([top]))[0, :3].astype(int) - list(shown)).max() <= 4, name


def test_the_page_and_the_picture_change_colour_at_the_same_temperatures():
    page = (Path(__file__).parent.parent / "site" / "geo.js").read_text("utf-8")
    assert tuple(map(float, re.search(r"STEPS_C = \[(.+?)\]", page)[1].split(","))) == LIMITS_C


def test_the_picture_fades_out_at_the_edge_of_the_area():
    y, x = goes.latlon_to_scan(np.array([-19.0, -57.0]), np.array([-77.0, -45.0]))
    y, x = np.linspace(y[0], y[1], 900), np.linspace(-0.05, 0.09, 1500)
    everywhere = goes.Image(None, np.full((900, 1500), -45.0), y, x)
    picture = np.asarray(Picture.open(io.BytesIO(render.frame(everywhere))).convert("RGBA"))
    middle = render.HEIGHT // 2
    assert picture[middle, render.WIDTH // 2, 3] > 180
    assert picture[middle, render.WIDTH - 1, 3] < 20
    assert picture[render.HEIGHT - 1, render.WIDTH // 2, 3] < 20


def test_the_edge_of_a_storm_has_no_colours_that_are_not_in_the_legend():
    blobs = [(-31.4 - i * 0.4, -64.2 + i * 0.7, 8 + i, -53 - 4 * i) for i in range(6)]
    picture = np.asarray(Picture.open(io.BytesIO(render.frame(image(blobs)))).convert("RGBA"))
    legend = render.colour(np.linspace(-90, 8, 900))[:, :3].astype(float)
    seen = np.unique(picture[picture[..., 3] > 90][:, :3], axis=0).astype(float)
    assert len(seen) > 5
    assert max(np.linalg.norm(legend - colour, axis=1).min() for colour in seen) < 25


def covered(image, probability):
    webp = render.clouds(image, np.broadcast_to(probability, image.top_c.shape))
    return np.asarray(Picture.open(io.BytesIO(webp)).convert("RGBA"))


def test_a_low_cloud_is_drawn_where_it_is_and_the_clear_sky_is_transparent():
    warm = image([])  # as warm as the ground: the picture of the storms shows nothing
    y, x = goes.latlon_to_scan(-31.4, -64.2, 1500.0)
    # So small that it would be somewhere else if it were placed as high as a storm.
    fog = np.hypot(warm.y[:, None] - y, warm.x[None, :] - x) < 3 * (warm.x[1] - warm.x[0])
    picture = covered(warm, fog)
    assert picture.shape == (render.HEIGHT, render.WIDTH, 4)
    assert pixel(picture, -31.4, -64.2)[3] > 150
    assert pixel(picture, -31.4, -62.5)[3] == 0
    assert pixel(picture, -50.0, -60.0)[3] == 0  # outside the hand-made image


def test_the_surer_and_the_higher_the_cloud_the_stronger_its_tone():
    unlikely, maybe, sure = (pixel(covered(image([]), p), -31.4, -64.2)[3] for p in (0.2, 0.6, 1.0))
    storm = pixel(covered(image([(-31.4, -64.2, 12, -75)]), 1.0), -31.4, -64.2)[3]
    assert unlikely == 0 < maybe < sure < storm


def test_a_high_cloud_is_in_the_same_place_as_in_the_picture_of_the_storms():
    storm = image([(-31.4, -64.2, 6, -75)])
    picture = covered(storm, image([(-31.4, -64.2, 8, -75)]).top_c < 0)
    shown = np.asarray(Picture.open(io.BytesIO(render.frame(storm))).convert("RGBA"))
    assert (picture[..., 3][shown[..., 3] > 240] > 200).all()


def test_the_clouds_have_a_single_colour():
    picture = covered(image([(-31.4, -64.2, 12, -75)]), 1.0)
    assert len(np.unique(picture[picture[..., 3] > 0][:, :3], axis=0)) == 1
