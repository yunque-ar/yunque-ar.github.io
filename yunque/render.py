"""Draws one image as a transparent WebP aligned with a Web Mercator map."""

import io
from functools import lru_cache

import numpy as np
from PIL import Image as Picture
from scipy.ndimage import gaussian_filter, map_coordinates

from yunque import goes
from yunque.height import LIMITS_C

WIDTH = 1692  # 58 pixels per degree, finer than the satellite, for smooth edges when the map is enlarged
FADE = 40  # map pixels over which the picture fades out at the edge of the area
COLOURS = 128  # about 400 KB a frame, like a lossy WebP, but without its pink and green halos

# The picture of the clouds: a single colour, stronger where a cloud is surer and higher.
# The light map darkens it (see site/mapstyle.js).
CLOUD = (255, 251, 243)
CLOUD_TONES = 16  # about 350 KB a picture
LOW_M = 1500.0  # the usual height of a low cloud over Argentina; placed as a storm, it would be 10 km off
LOW_TONE = 0.66  # the height only gives them relief: fog covers the sky as much as a storm

# Three flat steps for what may be a storm, from the limits of `height`: in a smooth scale
# the eye cannot tell one height from another. site/style.css repeats the colours.
STEPS = ((184, 80, 47), (245, 154, 53), (255, 238, 176))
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


@lru_cache(maxsize=2)
def _grid_scan(height_m: float = goes.CLOUD_M) -> tuple[np.ndarray, np.ndarray]:
    """Scan angles of a cloud of that height over the centre of every map pixel; the same for all images."""
    merc = _TOP - (np.arange(HEIGHT) + 0.5) / HEIGHT * (_TOP - _BOTTOM)
    lat = np.degrees(2 * np.arctan(np.exp(merc)) - np.pi / 2)
    lon = goes.WEST + (np.arange(WIDTH) + 0.5) / WIDTH * (goes.EAST - goes.WEST)
    return goes.latlon_to_scan(*np.meshgrid(lat, lon, indexing="ij"), height_m)


def _fade() -> np.ndarray:
    def ramp(n):
        i = np.arange(n)
        return np.clip(np.minimum(i, n - 1 - i) / FADE, 0, 1)

    return np.outer(ramp(HEIGHT), ramp(WIDTH))


def _on_map(values: np.ndarray, image: goes.Image, height_m: float = goes.CLOUD_M) -> np.ndarray:
    """What every map pixel has, interpolated between satellite pixels so that it can be enlarged."""
    y, x = _grid_scan(height_m)
    rows = (y - image.y[0]) / (image.y[1] - image.y[0])
    cols = (x - image.x[0]) / (image.x[1] - image.x[0])
    return map_coordinates(values, [rows, cols], order=1, cval=np.nan)


def _ramp(values: np.ndarray, zero: float, one: float) -> np.ndarray:
    """From 0 to 1 between two values; 0 where there is no data."""
    return np.nan_to_num(np.clip((values - zero) / (one - zero), 0, 1))


def frame(image: goes.Image) -> bytes:
    """WebP of the whole map area."""
    rgba = colour(_on_map(image.top_c, image))
    rgba[..., 3] = (rgba[..., 3] * _fade()).round()
    buffer = io.BytesIO()
    few = Picture.fromarray(rgba, "RGBA").quantize(COLOURS, Picture.Quantize.FASTOCTREE)
    few.convert("RGBA").save(buffer, "WEBP", lossless=True, method=4)
    return buffer.getvalue()


def clouds(image: goes.Image, probability: np.ndarray) -> bytes:
    """WebP of the whole map area with every cloud, low or high, in a single tone."""
    # Without the filter, loose pixels are scattered around every edge.
    smooth = gaussian_filter(np.nan_to_num(probability), 0.8, output="f4")
    top = _on_map(image.top_c, image)
    # A high cloud also hides what is behind it as seen from the satellite: that place is not drawn as clear.
    low = _ramp(_on_map(smooth, image, LOW_M), 0.3, 0.9)
    high = _ramp(_on_map(smooth, image), 0.3, 0.9) * _ramp(top, -10, -30)
    tone = np.maximum(low, high) * (LOW_TONE + (1 - LOW_TONE) * _ramp(top, 5, -55)) * _fade()
    rgba = np.empty((*tone.shape, 4), dtype="u1")
    rgba[..., :3] = CLOUD
    rgba[..., 3] = ((tone * CLOUD_TONES).round() * (255 / CLOUD_TONES)).round()
    buffer = io.BytesIO()
    Picture.fromarray(rgba, "RGBA").save(buffer, "WEBP", lossless=True, exact=True, method=4)
    return buffer.getvalue()
