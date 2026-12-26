"""Error of the projected positions."""

from datetime import timedelta

import numpy as np
import pytest

from scripts import backtest
from tests.helpers import T0, image
from tests.test_cells import crowd
from tests.test_tracks import cell
from yunque import tracks
from yunque.cells import Cell


def history(lons):
    state, states = tracks.EMPTY, []
    for i, lon in enumerate(lons):
        state = tracks.update(state, [cell(-31, lon)] if lon else [], T0 + timedelta(minutes=10 * i))
        states.append(state)
    return states


def test_a_steady_cell_is_projected_without_error_and_beats_standing_still():
    result = backtest.evaluate(history([-64 + 0.1 * i for i in range(8)]), minutes=30)
    assert result.count == 3  # images 3 to 5 have an arrow and an image 30 min later
    assert result.lost == 0
    assert result.p80_km == pytest.approx(0, abs=0.3)
    assert result.still_p80_km == pytest.approx(28.6, abs=0.2)


def test_a_cell_that_disappears_is_counted_as_lost():
    result = backtest.evaluate(history([-64, -63.9, -63.8, None, None, None]), minutes=30)
    assert (result.count, result.lost) == (0, 1)


def test_growth_after_each_trend():
    def big(area, top):
        return Cell("strong", -31, -64, area, top)

    frames = [big(1000, -60), big(1100, -65), big(1200, -65), big(1200, -65), big(1500, -65)]
    state, states = tracks.EMPTY, []
    for i, found in enumerate(frames):
        state = tracks.update(state, [found], T0 + timedelta(minutes=10 * i))
        states.append(state)
    assert backtest.growth(states, minutes=30) == {"cooling": (1, 1)}  # only the second image has both


def test_the_backtest_follows_the_same_point_as_the_page():
    storm = image([(-31.0, -64.0, 40, -60)])
    ((track,),) = [s.tracks for s in backtest.follow([(storm, crowd(-31.0, -64.6))])]
    assert track.points[-1].electric
    assert track.points[-1].spot == pytest.approx((-31.0, -64.6), abs=0.03)
    ((track,),) = [s.tracks for s in backtest.follow([(storm, np.empty((0, 2)))])]
    assert not track.points[-1].electric


def test_a_night_without_its_end_stops_before_any_download(monkeypatch, capsys):
    monkeypatch.setattr(backtest, "load", lambda *window: pytest.fail("it began to download"))
    one, two = "2026-12-22T21:00Z", "2026-12-23T04:00Z"
    monkeypatch.setattr("sys.argv", ["backtest", "--from", one, "--to", two, "--from", two])
    with pytest.raises(SystemExit):
        backtest.main()
    assert "each --from needs its --to" in capsys.readouterr().err


def test_the_backtest_uses_the_lightning_and_the_wind_as_the_page_does():
    images = [(image([(-31.0, -64.0, 40, -60)], 10 * i), crowd(-31.0, -64.0)) for i in range(2)]
    first, second = backtest.follow(images, lambda utc: np.stack([np.full((181, 360), 40.0)] * 2))
    assert first.tracks[0].speed_kmh == pytest.approx(56.6, abs=0.1)  # only the wind
    assert second.tracks[0].speed_kmh < 30  # and lightning that does not move
