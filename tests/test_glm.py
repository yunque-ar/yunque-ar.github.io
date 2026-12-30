"""Lightning reader, with files that follow NOAA's real layout."""

import io
from datetime import UTC, datetime, timedelta

import h5py
import numpy as np
import pytest

from yunque import glm, goes

START = datetime(2026, 12, 22, 22, 0, tzinfo=UTC)


def glm_file(lats, lons, flags=None) -> bytes:
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as f:
        f["flash_lat"] = np.array(lats, dtype="f4")
        f["flash_lon"] = np.array(lons, dtype="f4")
        f["flash_quality_flag"] = np.array(flags or [0] * len(lats), dtype="i2")
    return buffer.getvalue()


class Bucket:
    """One file every 20 s, each with one flash over Cordoba."""

    def __init__(self, broken=(), content=None):
        self.broken, self.content = set(broken), content or glm_file([-31.4], [-64.2])
        self.asked = []

    def fetch(self, url):
        if "list-type" in url:
            hour = datetime.strptime(url.split("GLM-L2-LCFA/")[1], "%Y/%j/%H/").replace(tzinfo=UTC)
            starts = [hour + timedelta(seconds=20 * i) for i in range(180)]
            return "".join(
                f"<Key>GLM-L2-LCFA/OR_GLM-L2-LCFA_G19_s{t:%Y%j%H%M%S}0_e.nc</Key>" for t in starts
            ).encode()
        second = (
            datetime.strptime(url.split("_s")[1][:13], "%Y%j%H%M%S").replace(tzinfo=UTC) - START
        ).total_seconds()
        assert 0 <= second < 600, "asked for a file outside the 10 minutes of the scan"
        self.asked.append(second)
        if second in self.broken:
            raise goes.SatelliteError("broken file")
        return self.content


def test_the_flashes_are_those_of_the_ten_minutes_that_the_scan_takes():
    found = glm.flashes(START, fetch=Bucket().fetch)
    assert found.shape == (30, 2)
    assert found[0] == pytest.approx([-31.4, -64.2], abs=1e-4)


def test_flashes_outside_the_map_and_doubtful_ones_are_left_out():
    content = glm_file([-31.4, 10.0, -31.4, -31.4], [-64.2, -64.2, -40.0, -64.2], [0, 0, 0, 3])
    assert len(glm.flashes(START, fetch=Bucket(content=content).fetch)) == 30


def test_a_quiet_sky_is_an_empty_list_and_not_an_error():
    assert glm.flashes(START, fetch=Bucket(content=glm_file([], [])).fetch).shape == (0, 2)


def test_some_missing_files_are_accepted_but_not_many():
    assert len(glm.flashes(START, fetch=Bucket(broken=[20, 40, 60]).fetch)) == 27
    with pytest.raises(goes.SatelliteError, match="26 of 30"):
        glm.flashes(START, fetch=Bucket(broken=[20, 40, 60, 80]).fetch)


def test_a_file_that_is_not_what_it_should_be_counts_as_missing():
    with pytest.raises(goes.SatelliteError, match="0 of 30"):
        glm.flashes(START, fetch=Bucket(content=b"not a file").fetch)


def test_the_latest_flashes_are_those_of_five_whole_minutes_that_are_already_stored():
    for seconds, end in ((29, 8), (30, 9), (59, 9)):
        bucket = Bucket()
        found, until = glm.latest(START + timedelta(minutes=9, seconds=seconds), fetch=bucket.fetch)
        assert (len(found), until) == (15, START + timedelta(minutes=end))
        assert (min(bucket.asked), max(bucket.asked)) == ((end - 5) * 60, end * 60 - 20)


def test_the_latest_flashes_need_almost_all_of_their_files():
    now = START + timedelta(minutes=9, seconds=30)
    assert len(glm.latest(now, fetch=Bucket(broken=[300]).fetch)[0]) == 14
    with pytest.raises(goes.SatelliteError, match="13 of 15"):
        glm.latest(now, fetch=Bucket(broken=[300, 400]).fetch)
