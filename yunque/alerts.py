"""The storm alerts of the SMN, the weather service of Argentina, from its open feed (CAP 1.2, CC BY 4.0)."""

import json
import logging
import re
import xml.etree.ElementTree as ET
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path

from yunque import goes
from yunque.tracks import iso

log = logging.getLogger(__name__)

INDEX = "https://ssl.smn.gob.ar/CAP/AR.php"
# Issued with the radar when a storm is about to hit, for 1 to 3 hours.
SHORT_INDEX = "https://ssl.smn.gob.ar/feeds/CAP/avisocortoplazo/rss_acpCAP.xml"
# The long alerts moved to www3: both servers of the SMN are taken.
DOCUMENT = re.compile(
    r"https://(?:ssl|www3)\.smn\.gob\.ar/feeds/CAP/(?:xml_generados|avisocortoplazo)/\w+\.xml", re.ASCII
)
SHORT = "/avisocortoplazo/"
CAP = "{urn:oasis:names:tc:emergency:cap:1.2}"
# The feed has no colour for storms. Its heat alerts name theirs, and it goes with the severity.
LEVELS = {"Moderate": "yellow", "Severe": "orange", "Extreme": "red"}

# The site allows 200 requests every 10 minutes and a batch has about 100 storms: each one is read once.
MOST_NEW = 150
MOST_FAILED = 5  # after these the site is down or has had enough: the rest waits for the next run
MAX_BYTES = 2_000_000
READING = 3  # how documents are read: what was kept from another way is read again, once
UNREADABLE = (ET.ParseError, ValueError, LookupError, OverflowError, TypeError, AttributeError)


def _tree(content: bytes) -> ET.Element:
    # Definitions can grow without end, and a zero byte means an encoding where they would not be seen.
    if len(content) > MAX_BYTES or b"\0" in content or b"<!" in content.replace(b"<![CDATA[", b""):
        raise ValueError("too large, or with definitions of its own")
    return ET.fromstring(content)


def _page(content: bytes) -> list[tuple[str, str]]:
    """The items of an index that came as a page instead of a feed: the SMN serves it both ways."""
    text = content.decode("utf-8", "replace")
    found = []
    for item in text.split('<div class="item">')[1:]:
        title = re.search(r'class="titulo">(.*?)</div>', item, re.DOTALL)
        link = re.search(r'href="([^"]*)"', item)
        if title and link:
            found.append((title[1], link[1]))
    # A page of an error, or with another shape, must not be read as a day without alerts.
    if len(content) > MAX_BYTES or "<title>RSS CAP SMN</title>" not in text or (not found and ".xml" in text):
        raise ValueError("a page that is not the list of the SMN")
    return found


def _links(content: bytes) -> list[str]:
    """The documents about storms of an index."""
    if content.lstrip().lower().startswith(b"<!doctype html"):
        items = _page(content)
    else:
        root = _tree(content)
        if root.tag != "rss":
            raise ValueError(f"expected a feed, got {root.tag}")
        items = [(item.findtext("title") or "", item.findtext("link") or "") for item in root.iter("item")]
    return [
        link.strip() for title, link in items if SHORT in link or title.strip().lower().startswith("tormenta")
    ]


def _saved(content: bytes, now: datetime) -> datetime:
    """When the server saved the document, or the moment of reading if it does not say."""
    try:
        return parsedate_to_datetime(content.modified).astimezone(UTC)
    except (AttributeError, TypeError, ValueError):
        return now


def _utc(text: str, mislabelled: bool) -> str:
    time = datetime.fromisoformat(text)
    return iso((time.replace(tzinfo=UTC) if mislabelled else time).astimezone(UTC))


def _area(text: str) -> list[list[float]]:
    points = [[float(n) for n in point.split(",")] for point in text.split()]
    if len(points) < 4 or not all(-90 <= lat <= 90 and -180 <= lon <= 180 for lat, lon in points):
        raise ValueError("impossible area")
    return [[lon, lat] for lat, lon in points]


def _alert(content: bytes, link: str, now: datetime) -> dict | None:
    """What a document warns about, or None when it is not a storm alert in force."""
    root = _tree(content)
    info = root.find(f"{CAP}info")
    if root.findtext(f"{CAP}status") != "Actual" or root.findtext(f"{CAP}msgType") == "Cancel":
        return None
    severity = info.findtext(f"{CAP}severity")
    if severity is None:  # without it nobody knows if it is an alert
        raise ValueError("no severity")
    level = LEVELS.get(severity)
    if level is None or "TORMENTA" not in info.findtext(f"{CAP}event").upper():
        return None
    short, told = SHORT in link, info.findtext(f"{CAP}description") or ""
    if short:  # the title of these ones names the dangers
        told = f"{info.findtext(f'{CAP}event')}. {told}"
    sent = root.findtext(f"{CAP}sent")
    # The SMN writes its hours in UTC and labels them -03:00. A document cannot be sent after it was saved, so
    # one that says so is read as UTC. Once the SMN mends its hours, they are taken as they come.
    mislabelled = datetime.fromisoformat(sent) - _saved(content, now) > timedelta(hours=1)
    return {
        "short": short,
        "level": level,
        "from_utc": _utc(info.findtext(f"{CAP}onset") or sent, mislabelled),
        "to_utc": _utc(info.findtext(f"{CAP}expires"), mislabelled),
        "text": " ".join(told.split()),
        "areas": [_area(polygon.text) for polygon in info.iter(f"{CAP}polygon")],
    }


def read(previous: dict | None, now: datetime, fetch: Callable[..., bytes] = goes.fetch) -> dict:
    """The alerts in force or to come. Only what the indexes list, and only what is new is downloaded."""
    links, pending = _links(fetch(INDEX, tries=2, timeout=30)), 0
    known: dict[str, dict | None] = {}
    unread: set[str] = set()  # read but not understood: not asked again, and never taken as no alert
    if previous and previous.get("reading") == READING:
        unread = set(previous["unread"])
        known = dict.fromkeys([*previous["silent"], *unread])
        for alert in previous["alerts"]:
            known |= dict.fromkeys(alert["sources"], {k: v for k, v in alert.items() if k != "sources"})
    try:
        links += _links(fetch(SHORT_INDEX, tries=2, timeout=30))
    except (goes.SatelliteError, *UNREADABLE) as error:
        log.warning("no new very short term notices: %s", error)
        links += [link for link in known if SHORT in link]
        pending += 1
    links = list(dict.fromkeys(links))
    unknown = [link for link in links if not DOCUMENT.fullmatch(link)]
    if unknown:  # the SMN moved its documents once: the page says that not all were read
        log.warning("%d storm alerts at addresses that are not known, as %s", len(unknown), unknown[0])
        pending += len(unknown)
        links = [link for link in links if DOCUMENT.fullmatch(link)]
    # The very short term notices first: they are the most urgent if not all fit in one run.
    new = sorted((link for link in links if link not in known), key=lambda link: SHORT not in link)
    pending += max(0, len(new) - MOST_NEW)
    failed: list[str] = []

    def one(link: str) -> None:
        if len(failed) < MOST_FAILED:
            try:
                content = fetch(link, tries=1, timeout=20)
            except goes.SatelliteError as error:
                log.warning("%s", error)
            else:
                try:
                    known[link] = _alert(content, link, now)
                except UNREADABLE as error:
                    log.warning("alert not understood, %s: %r", link, error)
                    known[link] = None
                    unread.add(link)
                return
        failed.append(link)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, new[:MOST_NEW]))

    told: dict[str, dict] = {}  # the same alert comes in the lists of several regions
    silent, lost = [], []
    for link in links:
        alert = known.get(link)
        if alert and alert["to_utc"] > iso(now):
            told.setdefault(json.dumps(alert, sort_keys=True), {**alert, "sources": []})["sources"].append(
                link
            )
        elif link in unread:
            lost.append(link)
        elif link in known:
            silent.append(link)
    return {
        "reading": READING,
        "checked_utc": iso(now),
        "pending": pending + len(failed) + len(lost),
        "alerts": list(told.values()),
        "silent": silent,
        "unread": lost,
    }


def update(path: Path, now: datetime, fetch: Callable[..., bytes] = goes.fetch) -> None:
    """Writes the alerts for the page. Without the feed the last ones stay, with the time they were read."""
    previous = None
    if path.exists():
        try:
            previous = json.loads(path.read_text("utf-8"))
            read(previous, now, lambda *_, **__: b"<rss/>")  # it has all that is needed from it
            for alert in previous["alerts"]:
                datetime.fromisoformat(alert["to_utc"])
        except Exception as error:
            log.warning("the kept alerts are damaged, starting again: %r", error)
            previous = None
    try:
        found = read(previous, now, fetch)
    except Exception as error:  # whatever happens with the alerts, the map of the storms is published
        log.warning("no alerts of the SMN: %s", error)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(found, separators=(",", ":"), ensure_ascii=False), "utf-8", newline="\n")
    log.info("%d storm alerts of the SMN, %d documents not read", len(found["alerts"]), found["pending"])
