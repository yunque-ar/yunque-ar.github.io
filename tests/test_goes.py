"""Satellite reader: navigation, file names and crop."""

import http.client
import io
from datetime import UTC, datetime

import h5py
import numpy as np
import pytest

from yunque import goes

# Worked example of NOAA's Product Definition and Users' Guide, Vol. 5 v3.0, sections 4.2.8.1 and 4.2.8.2.
GUIDE_Y, GUIDE_X = 0.095340, -0.024052
GUIDE_LAT, GUIDE_LON = 33.846162, -84.690932

KEY = "ABI-L2-CMIPF/2026/356/22/OR_ABI-L2-CMIPF-M6C13_G19_s20263562250204_e20263562259523_c20263562259597.nc"


def test_scan_angles_to_lat_lon_match_the_noaa_example():
    lat, lon = goes.scan_to_latlon(GUIDE_Y, GUIDE_X, height_m=0)
    assert lat == pytest.approx(GUIDE_LAT, abs=1e-6)
    assert lon == pytest.approx(GUIDE_LON, abs=1e-6)


def test_lat_lon_to_scan_angles_match_the_noaa_example():
    y, x = goes.latlon_to_scan(GUIDE_LAT, GUIDE_LON, height_m=0)
    assert y == pytest.approx(GUIDE_Y, abs=1e-6)
    assert x == pytest.approx(GUIDE_X, abs=1e-6)


def test_a_cloud_is_placed_under_its_top_and_not_where_it_is_seen_against_the_ground():
    lat, lon = -32.0, -64.0
    seen_lat, seen_lon = goes.scan_to_latlon(*goes.latlon_to_scan(lat, lon), height_m=0)
    # The satellite looks from the north-west: the top hides ground to the south-east.
    assert (seen_lat - lat) * 111.2 == pytest.approx(-9.2, abs=0.3)
    assert (seen_lon - lon) * 111.2 * np.cos(np.radians(lat)) == pytest.approx(3.4, abs=0.3)
    assert goes.scan_to_latlon(*goes.latlon_to_scan(lat, lon)) == pytest.approx((lat, lon), abs=1e-6)


def test_scan_angles_off_the_earth_are_nan():
    lat, lon = goes.scan_to_latlon(0.151, 0.151)
    assert np.isnan(lat) and np.isnan(lon)


def test_scan_start_comes_from_the_file_name():
    assert goes.scan_start(KEY) == datetime(2026, 12, 22, 22, 50, tzinfo=UTC)


def test_listing_keeps_only_band_13_files_in_time_order():
    later = KEY.replace("s20263562250204", "s20263562300204")
    xml = f"<R><Contents><Key>{later}</Key></Contents><Contents><Key>{KEY}</Key></Contents></R>"
    assert goes.parse_listing(xml) == [KEY, later]


def fake_file() -> io.BytesIO:
    """A full-disk file with NOAA's real layout: 200 K everywhere, one missing pixel over Cordoba."""
    size, scale, offset = 5424, 0.06145332, 89.62
    raw = np.full((size, size), round((200 - offset) / scale), dtype="i2")
    y, x = goes.latlon_to_scan(-31.4, -64.2)
    raw[round((0.151844 - y) / 5.6e-05), round((x + 0.151844) / 5.6e-05)] = -1
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as f:
        cmi = f.create_dataset("CMI", data=raw, chunks=(226, 226), compression="gzip")
        cmi.attrs.update({"scale_factor": [scale], "add_offset": [offset], "_FillValue": [-1]})
        for name, sign in (("x", 1), ("y", -1)):
            axis = f.create_dataset(name, data=np.arange(size, dtype="i2"))
            axis.attrs.update({"scale_factor": [sign * 5.6e-05], "add_offset": [-sign * 0.151844]})
        projection = f.create_dataset("goes_imager_projection", data=0)
        projection.attrs["longitude_of_projection_origin"] = [-75.0]
    buffer.seek(0)
    return buffer


def test_crop_covers_the_area_in_celsius_and_marks_missing_pixels():
    image = goes.read_crop(fake_file(), datetime(2026, 12, 22, 22, 50, tzinfo=UTC))
    lat, lon = goes.pixel_latlon(image)
    assert lat.shape == image.top_c.shape == lon.shape
    assert np.nanmin(lat) <= -56 and np.nanmax(lat) >= -20
    assert np.nanmin(lon) <= -76 and np.nanmax(lon) >= -47
    assert np.nanmedian(image.top_c) == pytest.approx(200 - 273.15, abs=0.05)
    row, col = np.argwhere(np.isnan(image.top_c))[0]
    assert np.isnan(image.top_c).sum() == 1
    assert (lat[row, col], lon[row, col]) == pytest.approx((-31.4, -64.2), abs=0.03)


def test_a_satellite_moved_to_another_position_is_rejected():
    buffer = fake_file()
    with h5py.File(buffer, "r+") as f:
        f["goes_imager_projection"].attrs["longitude_of_projection_origin"] = [-137.0]
    buffer.seek(0)
    with pytest.raises(goes.SatelliteError, match="-137"):
        goes.read_crop(buffer, datetime(2026, 12, 22, tzinfo=UTC))


def test_a_connection_cut_in_the_middle_is_tried_again(monkeypatch):
    class Cut:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self, _limit):
            raise http.client.IncompleteRead(b"half", 100)

    calls = []
    monkeypatch.setattr(goes.urllib.request, "urlopen", lambda *a, **k: calls.append(1) or Cut())
    monkeypatch.setattr(goes.time, "sleep", lambda _: None)
    with pytest.raises(goes.SatelliteError, match="cannot fetch"):
        goes.fetch("https://example.test/image")
    assert len(calls) == 3


def test_an_image_that_is_mostly_missing_is_rejected():
    # Publishing it would say "no storms" when the truth is "no data".
    buffer = fake_file()
    with h5py.File(buffer, "r+") as f:
        f["CMI"][2800:] = -1
    buffer.seek(0)
    with pytest.raises(goes.SatelliteError, match="missing"):
        goes.read_crop(buffer, datetime(2026, 12, 22, tzinfo=UTC))


def test_an_image_with_a_hole_in_the_map_is_rejected():
    # A storm inside the hole would be missing, and the map would look clear there.
    buffer = fake_file()
    with h5py.File(buffer, "r+") as f:
        rows, cols = goes._crop_slices(goes.axis(f["y"]), goes.axis(f["x"]))
        f["CMI"][rows.start : rows.start + (rows.stop - rows.start) // 20, cols] = -1
    buffer.seek(0)
    with pytest.raises(goes.IncompleteImage, match="missing"):
        goes.read_crop(buffer, datetime(2026, 12, 22, tzinfo=UTC))


def test_a_download_larger_than_the_limit_is_rejected(monkeypatch):
    monkeypatch.setattr(goes, "MAX_BYTES", 10)
    monkeypatch.setattr(goes.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(b"x" * 11))
    with pytest.raises(goes.SatelliteError, match="larger"):
        goes.fetch("https://example.test/image")
    monkeypatch.setattr(goes.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(b"x" * 10))
    assert goes.fetch("https://example.test/image") == b"x" * 10


def test_the_content_keeps_the_hour_at_which_the_server_saved_it(monkeypatch):
    def urlopen(*_, **__):
        body = io.BytesIO(b"x")
        body.headers = {"Last-Modified": "Wed, 23 Dec 2026 23:25:26 GMT"}
        return body

    monkeypatch.setattr(goes.urllib.request, "urlopen", urlopen)
    assert goes.fetch("https://example.test/x").modified == "Wed, 23 Dec 2026 23:25:26 GMT"


def test_a_part_of_a_file_is_never_taken_from_an_answer_with_the_whole_file(monkeypatch):
    asked = []

    def answer(status):
        def urlopen(request, timeout):
            asked.append(request.get_header("Range"))
            body = io.BytesIO(b"part")
            body.status = status
            return body

        return urlopen

    monkeypatch.setattr(goes.urllib.request, "urlopen", answer(206))
    assert goes.fetch("https://example.test/x", span="5-8") == b"part"
    assert asked == ["bytes=5-8"]
    monkeypatch.setattr(goes.urllib.request, "urlopen", answer(200))
    with pytest.raises(goes.SatelliteError):
        goes.fetch("https://example.test/x", span="5-8")
