"""Draws one image as a transparent WebP aligned with a Web Mercator map."""

import io
from functools import lru_cache
from typing import NamedTuple

import numpy as np
from PIL import Image as Picture
from scipy.ndimage import gaussian_filter, map_coordinates

from yunque import goes
from yunque.height import LIMITS_C

WIDTH = 1692  # 58 pixels per degree, finer than the satellite, for smooth edges when the map is enlarged
LIMB = (0.22, 0.3)  # how high the satellite is over a place, as a sine: under it the pixels are streaks
FADE = 40  # map pixels over which the picture fades out at the edge of the area
SHOWN = 0.9  # how much of a picture the page lets through (`sky` and `cloud`), to join two of them
COLOURS = 128  # about 400 KB a frame, like a lossy WebP, but without its pink and green halos

# The picture of the clouds: a single colour, stronger where a cloud is surer and higher.
# The light map darkens it (see site/mapstyle.js).
CLOUD = (255, 251, 243)
CLOUD_TONES = 16  # about 350 KB a picture
LOW_M = 1500.0  # the usual height of a low cloud over Argentina; placed as a storm, it would be 10 km off
LOW_TONE = 0.66  # the height only gives them relief: fog covers the sky as much as a storm

# Three flat steps for what may be a storm, from the limits of `height`: in a smooth scale
# the eye cannot tell one height from another. The higher, the darker. site/style.css repeats the colours.
STEPS = ((255, 238, 176), (245, 154, 53), (184, 80, 47))
EDGE_C = 0.8  # so that the steps are not jagged
# Cloud top temperature (C), red, green, blue, opacity. What is lower is grey, lighter the higher.
RAMP = np.array(
    [
        *(
            (top, *rgb, 238)
            for rgb, start, end in reversed(list(zip(STEPS, LIMITS_C, (*LIMITS_C[1:], -110), strict=True)))
            for top in (end + 0.01, start - EDGE_C)
        ),
        (LIMITS_C[0], 195, 204, 214, 200),
        (-30, 139, 150, 163, 150),
        (-5, 139, 150, 163, 50),
        (8, 139, 150, 163, 0),
    ],
    dtype=float,
)


def _mercator(lat):
    return np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


_TOP, _BOTTOM = _mercator(goes.NORTH), _mercator(goes.SOUTH)
HEIGHT = round(WIDTH * (_TOP - _BOTTOM) / np.radians(goes.EAST - goes.WEST))


class Sheet(NamedTuple):
    """What a picture covers, and its size in pixels."""

    area: goes.Area
    width: int
    height: int


def sheet(area: goes.Area, width: int) -> Sheet:
    """With square pixels on a Web Mercator map."""
    up = _mercator(area.north) - _mercator(area.south)
    return Sheet(area, width, round(width * up / np.radians(area.east - area.west)))


def _map_sheet() -> Sheet:
    return Sheet(goes.MAP, WIDTH, HEIGHT)


def pixel_of(lat: float, lon: float) -> tuple[int, int]:
    """Row and column of a point of the map area."""
    row = (_TOP - _mercator(lat)) / (_TOP - _BOTTOM) * HEIGHT
    col = (lon - goes.WEST) / (goes.EAST - goes.WEST) * WIDTH
    return min(int(row), HEIGHT - 1), min(int(col), WIDTH - 1)


def colour(top_c: np.ndarray) -> np.ndarray:
    """RGBA of each temperature; missing data is transparent."""
    rgba = np.stack([np.interp(top_c, RAMP[:, 0], RAMP[:, i]) for i in range(1, 5)], axis=-1)
    rgba[np.isnan(top_c)] = 0
    return rgba.round().astype("u1")


def _centres(area: goes.Area, width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
    """Latitude of each row of a picture and longitude of each column."""
    top, bottom = _mercator(area.north), _mercator(area.south)
    merc = top - (np.arange(height) + 0.5) / height * (top - bottom)
    lat = np.degrees(2 * np.arctan(np.exp(merc)) - np.pi / 2)
    return lat, area.west + (np.arange(width) + 0.5) / width * (area.east - area.west)


@lru_cache(maxsize=4)  # two heights for each of the two pictures
def _grid_scan(height_m: float = goes.CLOUD_M, on: Sheet | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Scan angles of a cloud of that height over the centre of every map pixel; the same for all images."""
    lat, lon = _centres(*(on or _map_sheet()))
    return goes.latlon_to_scan(*np.meshgrid(lat, lon, indexing="ij"), height_m)


def _ramps(i: np.ndarray, n: int) -> np.ndarray:
    return np.clip(np.minimum(i, n - 1 - i) / FADE, 0, 1)


def _fade(opacity: np.ndarray, on: Sheet | None = None, whole: float = 1) -> np.ndarray:
    """Fades a picture out at its edges. A wide one leaves out what the one of the map area draws over it."""
    if on is None:
        return opacity * np.outer(_ramps(np.arange(HEIGHT), HEIGHT), _ramps(np.arange(WIDTH), WIDTH))
    edges = np.outer(_ramps(np.arange(on.height), on.height), _ramps(np.arange(on.width), on.width))
    lat, lon = _centres(*on)
    height = np.outer(np.cos(np.radians(lat)), np.cos(np.radians(lon - goes.LON_0)))
    edges *= np.clip((height - LIMB[0]) / (LIMB[1] - LIMB[0]), 0, 1)
    rows = (_TOP - _mercator(lat)) / (_TOP - _BOTTOM) * HEIGHT - 0.5
    cols = (lon - goes.WEST) / (goes.EAST - goes.WEST) * WIDTH - 0.5
    above = opacity * np.outer(_ramps(rows, HEIGHT), _ramps(cols, WIDTH))
    # Two half pictures, one over the other, hide less than a whole one: with only the rest, the edge is seen.
    return edges * (opacity - above) / (1 - SHOWN * above / whole)


def _on_map(
    values: np.ndarray, image: goes.Image, height_m: float = goes.CLOUD_M, on: Sheet | None = None
) -> np.ndarray:
    """What every map pixel has, interpolated between satellite pixels so that it can be enlarged."""
    y, x = _grid_scan(height_m, on)
    rows = (y - image.y[0]) / (image.y[1] - image.y[0])
    cols = (x - image.x[0]) / (image.x[1] - image.x[0])
    return map_coordinates(values, [rows, cols], order=1, cval=np.nan)


def _ramp(values: np.ndarray, zero: float, one: float) -> np.ndarray:
    """From 0 to 1 between two values; 0 where there is no data."""
    return np.nan_to_num(np.clip((values - zero) / (one - zero), 0, 1))


def frame(image: goes.Image, on: Sheet | None = None) -> bytes:
    """WebP of the whole map area, or of another one."""
    rgba = colour(_on_map(image.top_c, image, on=on))
    rgba[..., 3] = _fade(rgba[..., 3], on, whole=255).round()
    buffer = io.BytesIO()
    few = Picture.fromarray(rgba, "RGBA").quantize(COLOURS, Picture.Quantize.FASTOCTREE)
    few.convert("RGBA").save(buffer, "WEBP", lossless=True, method=4)
    return buffer.getvalue()


def clouds(image: goes.Image, probability: np.ndarray, on: Sheet | None = None) -> bytes:
    """WebP of the whole map area, or of another one, with every cloud, low or high, in a single tone."""
    # Without the filter, loose pixels are scattered around every edge.
    smooth = gaussian_filter(np.nan_to_num(probability), 0.8, output="f4")
    top = _on_map(image.top_c, image, on=on)
    # A high cloud also hides what is behind it as seen from the satellite: that place is not drawn as clear.
    low = _ramp(_on_map(smooth, image, LOW_M, on), 0.3, 0.9)
    high = _ramp(_on_map(smooth, image, on=on), 0.3, 0.9) * _ramp(top, -10, -30)
    tone = np.maximum(low, high) * (LOW_TONE + (1 - LOW_TONE) * _ramp(top, 5, -55))
    rgba = np.empty((*tone.shape, 4), dtype="u1")
    rgba[..., :3] = CLOUD
    rgba[..., 3] = ((_fade(tone, on) * CLOUD_TONES).round() * (255 / CLOUD_TONES)).round()
    buffer = io.BytesIO()
    Picture.fromarray(rgba, "RGBA").save(buffer, "WEBP", lossless=True, exact=True, method=4)
    return buffer.getvalue()
