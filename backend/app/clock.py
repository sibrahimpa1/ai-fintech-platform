"""One clock for business time.

Everything that decides something from "today" (30-day windows, approval deadlines, audit
timestamps) reads `now()`. In production that is the wall clock. The demo's synthetic bank is
generated around DEMO_START, so a seeded database runs on a clock that starts there when the
database is created and ticks in real time from then on; the offset is stored with the data.

Leases, rate limits and token lifetimes use `wall()`: they are about real elapsed time.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

DEMO_START = datetime(2026, 11, 5, 9, 0, tzinfo=timezone.utc)

_frozen: datetime | None = None  # set only while seeding historical demo data
_offset = timedelta(0)


def wall() -> datetime:
    return datetime.now(timezone.utc)


def now() -> datetime:
    return _frozen or wall() + _offset


def freeze(value: datetime | None) -> None:
    global _frozen
    _frozen = value


def set_offset(value: timedelta) -> None:
    global _offset
    _offset = value


def aware(ts: datetime) -> datetime:
    """In UTC, always: SQLite drops the timezone, so a time with another offset would come back as a
    different moment."""
    return ts.astimezone(timezone.utc) if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


def add_business_days(start: datetime, days: int) -> datetime:
    out = start
    while days > 0:
        out += timedelta(days=1)
        if out.weekday() < 5:
            days -= 1
    return out


def business_days_between(start: datetime, end: datetime) -> int:
    n, day = 0, start
    while day.date() < end.date():
        day += timedelta(days=1)
        if day.weekday() < 5:
            n += 1
    return n
