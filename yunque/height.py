"""Reads the height of the cloud tops, which NOAA works out from each GOES-19 image."""

import io
from collections.abc import Callable
from datetime import timedelta

import h5py
import numpy as np

from yunque import goes

PRODUCT = "ABI-L2-ACHAF"
# NOAA publishes it 2 or 3 minutes after the image, so a run usually finds the one of the image before.
# Over 48 cells of 2026-12-23 that changed the height by 0.3 km (median), and one in ten by 1.6 km or more.
OLDEST = timedelta(minutes=20)

# Where each colour of a storm starts in the picture, from the lowest top to the highest.
LIMITS_C = (-52.0, -60.0, -68.0)
C_PER_KM = 7.0  # how much colder each kilometre is up there
BAND = 4  # degrees of latitude: the same temperature is 3 km lower in Patagonia than in Chaco
MIN_PIXELS = 100


def heights(image: goes.Image, fetch: Callable[[str], bytes] = goes.fetch) -> np.ndarray:
    """Metres above the sea at each pixel of the image, from the latest field; NaN where there is no cloud."""
    keys = goes.product_keys(PRODUCT, image.utc - OLDEST, image.utc + timedelta(minutes=1), fetch)
    if not keys:
        raise goes.SatelliteError(f"no cloud height in the 20 minutes before {image.utc:%H:%M} UTC")
    content = fetch(f"{goes.BUCKET}/{max(keys, key=goes.scan_start)}")
    try:
        with h5py.File(io.BytesIO(content), "r") as f:
            y, x, field = goes.axis(f["y"]), goes.axis(f["x"]), f["HT"]
            raw = field[:]
            metres = raw * float(field.attrs["scale_factor"][0]) + float(field.attrs["add_offset"][0])
            metres[raw == field.attrs["_FillValue"][0]] = np.nan
    except (OSError, KeyError) as error:
        raise goes.SatelliteError(f"cannot read the cloud height: {error}") from error
    rows = np.interp(-image.y, -y, np.arange(len(y))).round().astype(int)
    cols = np.interp(image.x, x, np.arange(len(x))).round().astype(int)
    return metres[np.ix_(rows, cols)]


def _bands(image: goes.Image) -> np.ndarray:
    """Latitude in the middle of the band of each pixel."""
    return np.floor(goes.pixel_latlon(image)[0] / BAND) * BAND + BAND / 2


def scale(image: goes.Image, metres: np.ndarray) -> list[list[float]]:
    """The middle of each band of latitude with enough cold cloud, and the km where each colour starts.

    One number is measured for each band, the height of the first limit, with all its cold pixels: the coldest
    ones alone are too few. Over 4 days of 2026 it was 0.15 km (median) away from the height of NOAA at each
    limit, and one in ten 0.7 km or more.
    """
    bands = _bands(image)
    cold = (image.top_c <= LIMITS_C[0] + 2) & (image.top_c >= LIMITS_C[-1] - 4) & np.isfinite(metres)
    first = metres / 1000 + (image.top_c - LIMITS_C[0]) / C_PER_KM
    found = []
    for middle in np.unique(bands[cold]):
        here = first[cold & (bands == middle)]
        if len(here) >= MIN_PIXELS:
            km = float(np.median(here))
            found.append([float(middle), *(round(km + (LIMITS_C[0] - c) / C_PER_KM, 1) for c in LIMITS_C)])
    return found


def agree(image: goes.Image, metres: np.ndarray, scale: list[list[float]]) -> np.ndarray:
    """No top lower than the scale says for its colour: a small one is lost in the 10 km pixels of NOAA."""
    lowest = np.full(metres.shape, np.nan)
    bands = _bands(image)
    for middle, *km in scale:
        for limit, start in zip(LIMITS_C, km, strict=True):
            lowest[(bands == middle) & (image.top_c <= limit)] = start * 1000
    return np.fmax(metres, lowest)
