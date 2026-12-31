"""The picture around the map area: South America, the oceans beside it and the edge of Antarctica.

It has half the detail, and no storm is followed there. It comes from the files that the map area already
needs, so nothing else is downloaded. The map area is left out of it: the page has a sharp one there.
"""

import io

import numpy as np
from scipy.ndimage import gaussian_filter

from yunque import clouds, goes, render
from yunque.height import LIMITS_C

AREA = goes.Area(west=-105.0, east=-18.0, south=-70.0, north=13.0)
SHEET = render.sheet(AREA, 2523)  # 29 pixels per degree. Many phones cannot draw a side of more than 4096
SMOOTH_PIXELS = 0.6  # the satellite has more detail: without it the edges are jagged and the files 12% larger


def _greyed(image: goes.Image) -> np.ndarray:
    """South of the map area the ice and the winter are as cold as a storm, and no lightning is seen."""
    south = np.nan_to_num(goes.pixel_latlon(image)[0]) < goes.SOUTH
    return np.where(south, np.maximum(image.top_c, LIMITS_C[0]), image.top_c)


def read(key: str) -> goes.Image:
    """The image of that file over the wide area."""
    found = goes.read_crop(io.BytesIO(goes.file(key)), goes.scan_start(key), AREA)
    return goes.Image(found.utc, gaussian_filter(_greyed(found), SMOOTH_PIXELS), found.y, found.x)


def cover(image: goes.Image) -> np.ndarray:
    """How likely a cloud is at each pixel of the wide image."""
    return clouds.probability(image, area=AREA)
