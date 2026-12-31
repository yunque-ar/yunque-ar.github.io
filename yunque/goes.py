"""Reads NOAA GOES-19 band 13 (clean infrared window) images over Argentina."""

import http.client
import io
import logging
import re
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import NamedTuple

import h5py
import numpy as np

log = logging.getLogger(__name__)

BUCKET = "https://noaa-goes19.s3.amazonaws.com"
FILE_PREFIX = "OR_ABI-L2-CMIPF-M6C13_G19_s"

# Area shown on the map, in degrees: Argentina, its borders and the south of Brazil.
WEST, EAST, SOUTH, NORTH = -76.0, -47.0, -56.0, -20.0


class Area(NamedTuple):
    """A piece of the map, in degrees."""

    west: float
    south: float
    east: float
    north: float


MAP = Area(west=WEST, south=SOUTH, east=EAST, north=NORTH)

# GOES imager projection, NOAA Product Definition and Users' Guide Vol. 5, section 4.2.8.
R_EQ, R_POL = 6378137.0, 6356752.31414
H = 35786023.0 + R_EQ
LON_0 = -75.0
# The satellite looks from the north-west, so a high cloud is seen over ground some 10 km to its south-east.
# Every pixel is placed as a cloud top of this height: right to 5 km for storms, to 10 for low clouds.
CLOUD_M = 12_000.0

KELVIN = 273.15
MAX_BYTES = 100_000_000  # an image is about 24 MB
MAX_MISSING = 0.5  # of the areas that are only drawn around the map
# Of the map, where a storm in a missing part would not be seen. A whole image lacks 0.36%.
MAX_MISSING_MAP = 0.01


class SatelliteError(Exception):
    """The satellite image cannot be fetched or is not what this reader expects."""


class IncompleteImage(SatelliteError):
    """Too much of the area is missing from the image."""


@dataclass(frozen=True)
class Image:
    """One image cropped to an area. Missing pixels are NaN."""

    utc: datetime
    top_c: np.ndarray
    y: np.ndarray
    x: np.ndarray


def scan_to_latlon(y, x, height_m=CLOUD_M):
    """Scan angles (radians) to latitude and longitude (degrees) at that height; NaN off the Earth."""
    y, x = np.asarray(y, dtype=float), np.asarray(x, dtype=float)
    r_eq, r_pol = R_EQ + height_m, R_POL + height_m
    ratio = (r_eq / r_pol) ** 2
    a = np.sin(x) ** 2 + np.cos(x) ** 2 * (np.cos(y) ** 2 + ratio * np.sin(y) ** 2)
    b = -2 * H * np.cos(x) * np.cos(y)
    c = H**2 - r_eq**2
    with np.errstate(invalid="ignore"):
        distance = (-b - np.sqrt(b**2 - 4 * a * c)) / (2 * a)
    sx = distance * np.cos(x) * np.cos(y)
    sy = -distance * np.sin(x)
    sz = distance * np.cos(x) * np.sin(y)
    lat = np.degrees(np.arctan(ratio * sz / np.hypot(H - sx, sy)))
    lon = LON_0 - np.degrees(np.arctan(sy / (H - sx)))
    return lat, lon


def latlon_to_scan(lat, lon, height_m=CLOUD_M):
    """Latitude and longitude (degrees) at that height to scan angles y, x (radians), if in sight."""
    r_eq, r_pol = R_EQ + height_m, R_POL + height_m
    phi, dlon = np.radians(lat), np.radians(np.asarray(lon) - LON_0)
    phi_c = np.arctan((r_pol / r_eq) ** 2 * np.tan(phi))
    rc = r_pol / np.sqrt(1 - (1 - (r_pol / r_eq) ** 2) * np.cos(phi_c) ** 2)
    sx = H - rc * np.cos(phi_c) * np.cos(dlon)
    sy = -rc * np.cos(phi_c) * np.sin(dlon)
    sz = rc * np.sin(phi_c)
    return np.arctan(sz / sx), np.arcsin(-sy / np.sqrt(sx**2 + sy**2 + sz**2))


def pixel_latlon(image: Image):
    """Latitude and longitude of every pixel of the crop."""
    return scan_to_latlon(*np.meshgrid(image.y, image.x, indexing="ij"))


def scan_start(key: str) -> datetime:
    """Start of the scan, to the minute, from the file name."""
    match = re.search(r"_s(\d{11})", key)
    if not match:
        raise SatelliteError(f"unexpected file name: {key}")
    return datetime.strptime(match.group(1), "%Y%j%H%M").replace(tzinfo=UTC)


def parse_listing(xml: str) -> list[str]:
    return sorted(k for k in re.findall(r"<Key>([^<]+)</Key>", xml) if FILE_PREFIX in k)


class Content(bytes):
    """What an address holds, with the hour at which its server saved it, if it tells one."""

    modified: str | None = None


def fetch(url: str, tries: int = 3, timeout: int = 60, span: str | None = None) -> Content:
    """The content of an address, or only the bytes of `span`, such as "0-99"."""
    request = urllib.request.Request(url, headers={"Range": f"bytes={span}"} if span else {})
    for attempt in range(1, tries + 1):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                if span and response.status != 206:
                    raise SatelliteError(f"{url} did not answer with a part of the file")
                content = Content(response.read(MAX_BYTES + 1))
                content.modified = getattr(response, "headers", {}).get("Last-Modified")
                if len(content) > MAX_BYTES:
                    raise SatelliteError(f"{url} is larger than {MAX_BYTES} bytes")
                return content
        except (OSError, http.client.HTTPException) as error:  # URLError is an OSError
            log.warning("attempt %d of %d failed for %s: %s", attempt, tries, url, error)
            if attempt == tries:
                raise SatelliteError(f"cannot fetch {url}: {error}") from error
            time.sleep(2 * attempt)
    raise AssertionError("unreachable")


def keys_since(start: datetime, end: datetime) -> list[str]:
    """Band 13 full-disk files whose scan started inside [start, end], oldest first."""
    hour = start.replace(minute=0, second=0, microsecond=0)
    keys: list[str] = []
    while hour <= end:
        prefix = f"ABI-L2-CMIPF/{hour:%Y/%j/%H}/{FILE_PREFIX}"
        keys += parse_listing(fetch(f"{BUCKET}/?list-type=2&prefix={prefix}").decode())
        hour += timedelta(hours=1)
    return [k for k in keys if start <= scan_start(k) <= end]


def product_keys(
    product: str, start: datetime, end: datetime, fetch: Callable[[str], bytes] = fetch
) -> list[str]:
    """Files of another product whose scan started from `start` until just before `end`."""
    hour, keys = start.replace(minute=0, second=0, microsecond=0), []
    while hour < end:
        listing = fetch(f"{BUCKET}/?list-type=2&prefix={product}/{hour:%Y/%j/%H}/").decode()
        keys += re.findall(rf"<Key>({product}/[^<]+)</Key>", listing)
        hour += timedelta(hours=1)
    return [k for k in keys if start <= scan_start(k) < end]


@lru_cache(maxsize=2)  # the image and its clouds, some 50 MB, that the wide picture reads again
def file(key: str, fetch: Callable[[str], bytes] = fetch) -> bytes:
    """A whole file of the satellite, which never changes once it is there."""
    return fetch(f"{BUCKET}/{key}")


def download(key: str) -> Image:
    return read_crop(io.BytesIO(file(key)), scan_start(key))


def axis(dataset: h5py.Dataset) -> np.ndarray:
    """Scan angles of the rows or the columns of a file."""
    return dataset[:] * dataset.attrs["scale_factor"][0] + dataset.attrs["add_offset"][0]


def _crop_slices(y: np.ndarray, x: np.ndarray, area: Area = MAP) -> tuple[slice, slice]:
    """Smallest block of pixels that holds the whole area."""
    west, south, east, north = area
    lats, lons = np.linspace(south, north, 200), np.linspace(west, east, 200)
    edge_lat = np.concatenate([lats, lats, np.full(200, south), np.full(200, north)])
    edge_lon = np.concatenate([np.full(200, west), np.full(200, east), lons, lons])
    edge_y, edge_x = latlon_to_scan(edge_lat, edge_lon)
    rows = np.flatnonzero((y >= edge_y.min()) & (y <= edge_y.max()))
    cols = np.flatnonzero((x >= edge_x.min()) & (x <= edge_x.max()))
    return slice(rows[0] - 1, rows[-1] + 2), slice(cols[0] - 1, cols[-1] + 2)


def read_area(
    source, name: str, utc: datetime, area: Area = MAP
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A variable of a full-disk file over an area, and the scan angles of its rows and columns."""
    try:
        with h5py.File(source, "r") as f:
            lon_0 = float(f["goes_imager_projection"].attrs["longitude_of_projection_origin"][0])
            if lon_0 != LON_0:
                raise SatelliteError(f"the satellite is at longitude {lon_0}, expected {LON_0}")
            y, x = axis(f["y"]), axis(f["x"])
            rows, cols = _crop_slices(y, x, area)
            field = f[name]
            raw = field[rows, cols]
            values = raw * float(field.attrs["scale_factor"][0]) + float(field.attrs["add_offset"][0])
            values[raw == field.attrs["_FillValue"][0]] = np.nan
    except (OSError, KeyError) as error:
        raise SatelliteError(f"cannot read the image of {utc:%Y-%m-%d %H:%M} UTC: {error}") from error
    missing = float(np.isnan(values).mean())
    # The finder of storms reads the image of the map; the clouds and the wide picture are only drawn.
    if missing > (MAX_MISSING_MAP if (name, area) == ("CMI", MAP) else MAX_MISSING):
        raise IncompleteImage(f"{missing:.1%} of the image of {utc:%Y-%m-%d %H:%M} UTC is missing")
    return values, y[rows], x[cols]


def read_crop(source, utc: datetime, area: Area = MAP) -> Image:
    """Reads an area of a full-disk file, in degrees Celsius."""
    kelvin, y, x = read_area(source, "CMI", utc, area)
    return Image(utc=utc, top_c=(kelvin - KELVIN).astype("f4"), y=y, x=x)
