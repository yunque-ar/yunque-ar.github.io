import json
from datetime import UTC, datetime, timedelta

import pytest

from yunque import alerts, goes

NOW = datetime(2026, 12, 23, 19, 30, tzinfo=UTC)
DOCS = "https://ssl.smn.gob.ar/feeds/CAP/"
CORDOBA = "-32,-65 -32,-63 -31,-63 -31,-65 -32,-65"


def cap(event="Tormentas", severity="Moderate", onset="2026-12-23T21:00:00-03:00", area=CORDOBA, **more):
    start = f"<onset>{onset}</onset>" if onset else ""
    return f"""<?xml version="1.0"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><sent>2026-12-23T12:45:18-03:00</sent>
<status>{more.get("status", "Actual")}</status><msgType>{more.get("kind", "Update")}</msgType><info>
<event>{event}</event><severity>{severity}</severity>{start}
<expires>{more.get("expires", "2026-12-24T08:59:59-03:00")}</expires>
<description>Tormentas fuertes, con granizo y r&#xE1;fagas.</description>
<area><areaDesc></areaDesc><polygon>{area}</polygon></area></info></alert>""".encode()


def rss(*items):
    found = "".join(f"<item><title>{t}</title><link>{link}</link></item>" for t, link in items)
    return f'<?xml version="1.0"?><rss version="2.0"><channel>{found}</channel></rss>'.encode()


QUIET = rss(("Aviso Meteorologico a muy Corto Plazo", "https://www.smn.gob.ar/rss"))


class Smn:
    """The site of the SMN, with what was asked to it."""

    def __init__(self, index=QUIET, short=QUIET, **docs):
        self.pages = {alerts.INDEX: index, alerts.SHORT_INDEX: short, **docs}
        self.asked = []

    def __call__(self, url, **_):
        self.asked.append(url)
        page = self.pages.get(url)
        if page is None:
            raise goes.SatelliteError(f"cannot fetch {url}")
        return page


def storm(name):
    return ("Tormentas", f"{DOCS}xml_generados/{name}.xml")


def smn(short=QUIET, **docs):
    return Smn(rss(*map(storm, docs)), short, **{storm(name)[1]: doc for name, doc in docs.items()})


def test_an_alert_tells_its_level_its_hours_and_its_area(tmp_path):
    path = tmp_path / "alerts.json"
    alerts.update(path, NOW, smn(a=cap()))
    data = json.loads(path.read_text("utf-8"))
    (alert,) = data["alerts"]
    assert data["checked_utc"] == "2026-12-23T19:30:00Z"
    assert data["pending"] == 0
    assert (alert["level"], alert["short"]) == ("yellow", False)
    assert (alert["from_utc"], alert["to_utc"]) == ("2026-12-24T00:00:00Z", "2026-12-24T11:59:59Z")
    assert alert["text"] == "Tormentas fuertes, con granizo y ráfagas."
    assert alert["areas"][0][0] == [-65.0, -32.0]


@pytest.mark.parametrize(
    ("severity", "level"), [("Moderate", "yellow"), ("Severe", "orange"), ("Extreme", "red")]
)
def test_the_colour_comes_from_the_severity(tmp_path, severity, level):
    found = alerts.read(None, NOW, smn(a=cap(severity=severity)))
    assert found["alerts"][0]["level"] == level


def page(*items):
    """The index as the SMN also serves it: a page instead of a feed."""
    found = "".join(
        f'<div class="item">\n<div class="titulo">\n{t}</div>\n<div class="link">\n'
        f'<a href="{link}" target="_blank">\nVer XML CAP\n</a></div></div>'
        for t, link in items
    )
    return (
        f"<!DOCTYPE html>\n<html><head><title>RSS CAP SMN</title></head><body>{found}</body></html>".encode()
    )


@pytest.mark.parametrize("index", [rss, page])
def test_the_long_alerts_of_the_other_server_of_the_smn_are_read(index):
    link = "https://www3.smn.gob.ar/feeds/CAP/xml_generados/CAP_2026_Tormenta_Llanura_alertas_1.xml"
    site = Smn(index(("Tormentas", link), ("Viento", f"{DOCS}xml_generados/w.xml")), **{link: cap()})
    found = alerts.read(None, NOW, site)
    assert ([a["sources"] for a in found["alerts"]], found["pending"]) == ([[link]], 0)
    assert site.asked == [alerts.INDEX, alerts.SHORT_INDEX, link]


def test_a_storm_listed_at_an_unknown_address_is_counted_as_not_read():
    found = alerts.read(None, NOW, Smn(rss(("Tormentas", "https://example.com/feeds/CAP/x.xml"))))
    assert (found["alerts"], found["pending"]) == ([], 1)


def test_the_same_alert_twice_is_told_once():
    found = alerts.read(None, NOW, smn(a=cap(), b=cap()))
    assert len(found["alerts"]) == 1
    assert len(found["alerts"][0]["sources"]) == 2


def test_only_storms_that_are_real_and_not_over():
    docs = {
        "rain": cap(event="Lluvias"),
        "drill": cap(status="Exercise"),
        "cancelled": cap(kind="Cancel"),
        "over": cap(onset="2026-12-23T12:45:18-03:00", expires="2026-12-23T14:59:59-03:00"),
        "odd": cap(severity="Unknown"),
    }
    assert alerts.read(None, NOW, smn(**docs))["alerts"] == []


def test_other_warnings_and_other_sites_are_not_downloaded():
    index = rss(
        ("Viento", f"{DOCS}xml_generados/w.xml"), ("Tormentas", "https://example.com/feeds/CAP/x.xml")
    )
    site = Smn(index)
    assert alerts.read(None, NOW, site)["alerts"] == []
    assert site.asked == [alerts.INDEX, alerts.SHORT_INDEX]


def test_a_document_is_downloaded_only_once_even_if_it_says_nothing():
    site = smn(a=cap(), over=cap(expires="2026-12-23T14:59:59-03:00"))
    first = alerts.read(None, NOW, site)
    site.asked.clear()
    again = alerts.read(json.loads(json.dumps(first)), NOW + timedelta(minutes=10), site)
    assert site.asked == [alerts.INDEX, alerts.SHORT_INDEX]
    assert again["alerts"] == first["alerts"]


def test_what_was_kept_from_another_way_of_reading_is_read_again():
    site = smn(a=cap(), over=cap(expires="2026-12-23T14:59:59-03:00"))
    kept = alerts.read(None, NOW, site)
    del kept["reading"]  # as the file of before says
    site.asked.clear()
    again = alerts.read(kept, NOW, site)
    assert sorted(site.asked[2:]) == [storm("a")[1], storm("over")[1]]
    assert again["reading"] == alerts.READING


def test_the_very_short_term_notices_are_read_first(monkeypatch):
    monkeypatch.setattr(alerts, "MOST_NEW", 1)
    link = f"{DOCS}avisocortoplazo/x.xml"
    site = smn(rss(("Aviso", link)), a=cap())
    site.pages[link] = cap(severity="Severe", expires="2026-12-23T18:00:00-03:00")
    (alert,) = alerts.read(None, NOW, site)["alerts"]
    assert alert["short"]


def test_an_alert_that_leaves_the_index_is_forgotten():
    first = alerts.read(None, NOW, smn(a=cap(), b=cap(severity="Severe")))
    assert [a["level"] for a in alerts.read(first, NOW, smn(b=cap(severity="Severe")))["alerts"]] == [
        "orange"
    ]


def test_a_very_short_term_notice_starts_when_it_was_sent():
    link = f"{DOCS}avisocortoplazo/2026_12_23_1620_cap_es.xml"
    notice = cap(
        event="TORMENTAS FUERTES CON CAIDA DE GRANIZO - AVISO NARANJA", severity="Severe", onset=None
    )
    site = Smn(short=rss(("Aviso Meteorologico a muy Corto Plazo", link)), **{link: notice})
    (alert,) = alerts.read(None, NOW, site)["alerts"]
    assert (alert["short"], alert["level"]) == (True, "orange")
    assert alert["from_utc"] == "2026-12-23T15:45:18Z"
    assert alert["text"].startswith("TORMENTAS FUERTES CON CAIDA DE GRANIZO")  # only its title names it


def document(sent, expires, saved=None, onset=""):
    """A document with these hours and, if given, the hour at which the server of the SMN saved it."""
    text = cap(onset=onset, expires=expires).replace(b"2026-12-23T12:45:18-03:00", sent.encode())
    page = goes.Content(text)
    page.modified = saved
    return page


@pytest.mark.parametrize(
    ("sent", "onset", "expires", "saved", "hours"),
    [
        (  # the SMN writes the UTC hour and labels it -03:00: it cannot be saved before it is sent
            "2026-12-23T23:24:00-03:00",
            "",
            "2026-12-24T01:24:00-03:00",
            "Wed, 23 Dec 2026 23:25:26 GMT",
            ("2026-12-23T23:24:00Z", "2026-12-24T01:24:00Z"),
        ),
        (  # and in the ordinary alerts too
            "2026-12-23T23:56:50-03:00",
            "2026-12-24T03:00:00-03:00",
            "2026-12-24T08:59:59-03:00",
            "Thu, 24 Dec 2026 00:00:04 GMT",
            ("2026-12-24T03:00:00Z", "2026-12-24T08:59:59Z"),
        ),
        (  # once it writes the hour of Argentina, its label counts
            "2026-12-23T20:24:00-03:00",
            "",
            "2026-12-23T22:24:00-03:00",
            "Wed, 23 Dec 2026 23:25:26 GMT",
            ("2026-12-23T23:24:00Z", "2026-12-24T01:24:00Z"),
        ),
        (  # or once it labels UTC as UTC
            "2026-12-23T23:24:00+00:00",
            "",
            "2026-12-24T01:24:00+00:00",
            "Wed, 23 Dec 2026 23:25:26 GMT",
            ("2026-12-23T23:24:00Z", "2026-12-24T01:24:00Z"),
        ),
        (  # a server that does not say when: it cannot be sent after the moment of reading either
            "2026-12-23T23:24:00-03:00",
            "",
            "2026-12-24T01:24:00-03:00",
            None,
            ("2026-12-23T23:24:00Z", "2026-12-24T01:24:00Z"),
        ),
    ],
)
def test_the_hours_are_those_at_which_the_notice_was_really_sent(sent, onset, expires, saved, hours):
    now = datetime(2026, 12, 24, 0, 6, tzinfo=UTC)
    (alert,) = alerts.read(None, now, smn(a=document(sent, expires, saved, onset)))["alerts"]
    assert (alert["from_utc"], alert["to_utc"]) == hours


def test_what_could_not_be_read_is_counted_and_asked_again():
    site = smn(a=cap(), b=cap(severity="Severe"))
    lost = site.pages.pop(storm("b")[1])
    first = alerts.read(None, NOW, site)
    assert (len(first["alerts"]), first["pending"]) == (1, 1)
    site.pages[storm("b")[1]] = lost
    again = alerts.read(first, NOW, site)
    assert (len(again["alerts"]), again["pending"]) == (2, 0)


@pytest.mark.parametrize(
    "damaged",
    [b"<html>no", b"", cap(area="nowhere"), cap(expires="soon"), b'<!DOCTYPE a [<!ENTITY b "c">]>' + cap()],
)
def test_a_damaged_document_does_not_stop_the_others(damaged):
    found = alerts.read(None, NOW, smn(a=damaged, b=cap()))
    assert len(found["alerts"]) == 1
    assert found["pending"] == 1  # nobody knows what it says, so the page cannot say there are no alerts


@pytest.mark.parametrize(
    "damaged", [cap(area="nowhere"), cap().replace(b"<severity>Moderate</severity>", b"")]
)
def test_what_is_not_understood_stays_counted_without_asking_again(damaged):
    site = smn(a=damaged)
    first = alerts.read(None, NOW, site)
    del site.pages[storm("a")[1]]  # asking for it again would raise
    again = alerts.read(first, NOW + timedelta(minutes=10), site)
    assert (first["alerts"], first["pending"]) == ([], 1)
    assert (again["alerts"], again["pending"]) == ([], 1)


def test_what_was_not_understood_is_forgotten_when_it_leaves_the_list():
    first = alerts.read(None, NOW, smn(a=cap(area="nowhere")))
    again = alerts.read(first, NOW + timedelta(minutes=10), smn(b=cap()))
    assert (again["pending"], again["unread"]) == (0, [])


def test_no_more_than_what_the_site_allows(monkeypatch):
    monkeypatch.setattr(alerts, "MOST_NEW", 1)
    found = alerts.read(None, NOW, smn(a=cap(), b=cap(severity="Severe")))
    assert (len(found["alerts"]), found["pending"]) == (1, 1)


UNREAD = b"<!DOCTYPE html><title>RSS CAP SMN</title><a href='https://www3.smn.gob.ar/a.xml'>x</a>"


@pytest.mark.parametrize("index", [None, b"<!DOCTYPE html><html></html>", b"<html></html>", UNREAD])
def test_without_the_index_the_last_ones_stay_with_the_time_they_were_read(tmp_path, index):
    path = tmp_path / "alerts.json"
    alerts.update(path, NOW, smn(a=cap()))
    before = path.read_text("utf-8")
    alerts.update(path, NOW + timedelta(hours=1), Smn(index))
    assert path.read_text("utf-8") == before


def test_without_the_short_index_the_alerts_go_on():
    site = smn(a=cap())
    site.pages[alerts.SHORT_INDEX] = None
    found = alerts.read(None, NOW, site)
    assert (len(found["alerts"]), found["pending"]) == (1, 1)


def test_a_damaged_file_of_before_does_not_stop_the_new_one(tmp_path):
    path = tmp_path / "data" / "alerts.json"
    path.parent.mkdir()
    path.write_text('{"alerts": 3}', "utf-8")
    alerts.update(path, NOW, smn(a=cap()))
    assert len(json.loads(path.read_text("utf-8"))["alerts"]) == 1


@pytest.mark.parametrize(
    "strange",
    [
        cap().replace(b'version="1.0"', b'version="1.0" encoding="nope"'),
        cap(expires="9999-12-31T23:00:00-03:00"),
        cap(onset="0001-01-01T00:00:00+03:00"),
        cap().decode().replace('<?xml version="1.0"?>', "<!DOCTYPE alert>").encode("utf-16"),
    ],
)
def test_no_document_can_stop_the_publication(tmp_path, strange):
    path = tmp_path / "alerts.json"
    alerts.update(path, NOW, smn(a=strange, b=cap()))
    data = json.loads(path.read_text("utf-8"))
    assert [alert["sources"] for alert in data["alerts"]] == [[storm("b")[1]]]


def test_nothing_that_the_site_does_can_stop_the_publication(tmp_path):
    def broken(*_, **__):
        raise RuntimeError("something nobody thought of")

    alerts.update(tmp_path / "alerts.json", NOW, broken)
    assert not (tmp_path / "alerts.json").exists()


def test_without_the_short_index_its_notices_in_force_stay():
    link = f"{DOCS}avisocortoplazo/x.xml"
    first = alerts.read(
        None, NOW, Smn(short=rss(("Aviso", link)), **{link: cap(expires="2026-12-23T18:00:00-03:00")})
    )
    assert len(first["alerts"]) == 1
    again = alerts.read(first, NOW + timedelta(minutes=10), Smn(short=None))
    assert again["alerts"] == first["alerts"]
    assert again["pending"] == 1
    assert alerts.read(first, NOW + timedelta(hours=2), Smn(short=None))["alerts"] == []


def test_a_kept_alert_without_its_end_does_not_stay_for_ever(tmp_path):
    path = tmp_path / "alerts.json"
    alerts.update(path, NOW, smn(a=cap()))
    kept = json.loads(path.read_text("utf-8"))
    kept["alerts"][0]["to_utc"] = 5
    path.write_text(json.dumps(kept), "utf-8")
    alerts.update(path, NOW, smn(a=cap()))
    assert json.loads(path.read_text("utf-8"))["alerts"][0]["to_utc"] == "2026-12-24T11:59:59Z"
