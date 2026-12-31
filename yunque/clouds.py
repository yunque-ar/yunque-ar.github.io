"""Reads how likely a cloud is at each pixel, which NOAA works out from each GOES-19 image.

It sees fog and low clouds, which in band 13 are as warm as the ground, in the same way by day, at night
and at dawn. The README says how often.
"""

import io
from collections.abc import Callable
from datetime import timedelta

import numpy as np

from yunque import goes

PRODUCT = "ABI-L2-ACMF"
SCAN = timedelta(minutes=10)  # one image every 10 minutes


def probability(
    image: goes.Image, fetch: Callable[[str], bytes] = goes.fetch, area: goes.Area = goes.MAP
) -> np.ndarray:
    """From 0, clear, to 1, cloudy, at each pixel of the image; NaN where it is missing."""
    # NOAA publishes it half a minute after band 13, before a run starts.
    keys = goes.product_keys(PRODUCT, image.utc, image.utc + SCAN, fetch)
    if not keys:
        raise goes.SatelliteError(f"no cloud probability for {image.utc:%H:%M} UTC")
    content = goes.file(keys[0], fetch)
    found, _, _ = goes.read_area(io.BytesIO(content), "Cloud_Probabilities", image.utc, area)
    if found.shape != image.top_c.shape:
        raise goes.SatelliteError(f"the cloud probability has {found.shape} pixels, not {image.top_c.shape}")
    return found
