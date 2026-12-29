"""Reader of the cloud top height, with files that follow NOAA's real layout."""

import io
from datetime import timedelta

import h5py
import numpy as np
import pytest

from tests.helpers import STEP, T0, image
from yunque import goes, height

COARSE = 5 * STEP  # the field has one pixel of 10 km for every 5 of the image


def height_file(metres) -> bytes:
    """The area of the test image. Rows go from north to south, like in the real file."""
    y0, x0 = goes.latlon_to_scan(-31.4, -64.2)
    n = metres.shape[0]
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as f:
        for name, start, step in (("y", y0 + n // 2 * COARSE, -COARSE), ("x", x0 - n // 2 * COARSE, COARSE)):
            f[name] = np.arange(n, dtype="i2")
            f[name].attrs["scale_factor"], f[name].attrs["add_offset"] = [step], [start]
        f["HT"] = np.where(np.isnan(metres), 65535, metres / 0.5).astype("u2")
        f["HT"].attrs["scale_factor"], f["HT"].attrs["add_offset"] = [0.5], [0.0]
        f["HT"].attrs["_FillValue"] = np.array([65535], dtype="u2")
    return buffer.getvalue()


def bucket(*minutes, content=b""):
    """Files that started these minutes before the image."""
    asked = []

    def fetch(url):
        if "list-type" not in url:
            asked.append(url)
            return content
        times = [T0 - timedelta(minutes=m) for m in minutes]
        keys = [f"ABI-L2-ACHAF/{t:%Y/%j/%H}/OR_ABI-L2-ACHAF-M6_G19_s{t:%Y%j%H%M}206_e.nc" for t in times]
        hour = url.split("prefix=")[1]
        return "".join(f"<Key>{k}</Key>" for k in keys if k.startswith(hour)).encode()

    return fetch, asked


def test_each_pixel_of_the_image_gets_the_height_of_its_place():
    metres = np.full((70, 70), 2000.0)
    metres[:35] = 16000  # the northern half
    metres[0, 0] = np.nan
    fetch, _ = bucket(0, content=height_file(metres))
    found = height.heights(image([]), fetch)
    assert found.shape == (300, 300)
    assert found[10, 150] == pytest.approx(16000) and found[290, 150] == pytest.approx(2000)


def test_the_latest_field_is_used_and_an_old_one_is_not():
    fetch, asked = bucket(-10, 10, 20, content=height_file(np.full((70, 70), 9000.0)))
    height.heights(image([]), fetch)
    assert len(asked) == 1 and f"{T0 - timedelta(minutes=10):%Y%j%H%M}" in asked[0]
    with pytest.raises(goes.SatelliteError):
        height.heights(image([]), bucket(30)[0])


def test_a_damaged_file_is_an_error_that_the_run_understands():
    with pytest.raises(goes.SatelliteError):
        height.heights(image([]), bucket(0, content=b"not a file")[0])


def test_the_scale_tells_the_height_where_each_colour_starts():
    storm = image([(-31.4, -64.2, 12, -59)])
    metres = np.where(storm.top_c < -50, 13500.0, 2000.0)
    assert height.scale(storm, metres) == [[-30.0, 12.5, 13.6, 14.8]]


def test_too_little_cloud_gives_no_scale():
    storm = image([(-31.4, -64.2, 3, -59)])
    assert height.scale(storm, np.full(storm.top_c.shape, 13500.0)) == []
    assert height.scale(image([]), np.full(storm.top_c.shape, 2000.0)) == []


def test_a_small_top_is_not_lower_than_its_colour():
    # 2026-12-29: NOAA, on pixels of 10 km, gave 11 km to a small top of -64 C that the scale puts over 13 km.
    storms = image([(-31.4, -64.2, 12, -59), (-31.4, -63.2, 2, -64)])
    metres = np.where(storms.top_c < -60, 11000.0, 13500.0)
    raised = height.agree(storms, metres, height.scale(storms, metres))
    assert np.unique(raised[storms.top_c < -60]) == pytest.approx([13600], abs=100)
    assert (raised[storms.top_c > -60] == 13500).all()
    assert (height.agree(storms, metres, []) == metres).all()
