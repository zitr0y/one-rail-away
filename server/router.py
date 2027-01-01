"""Journeys from a station, computed by router.c from the pipeline's timetable.bin."""

import ctypes as c
import json
import mmap
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from pathlib import Path
from threading import Lock

MAGIC = b"OSETT001"
TIERS = 3
CHANGE_MIN = 10
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

_INT32, _INT16, _UINT32 = (c.POINTER(t) for t in (c.c_int32, c.c_int16, c.c_uint32))


class _Net(c.Structure):
    _fields_ = [
        ("stations", c.c_int32), ("patterns", c.c_int32),
        *((name, _INT32) for name in (
            "pattern_stop", "stops", "pattern_trip", "trip_name", "pattern_time")),
        ("times", _INT16),
        *((name, _INT32) for name in ("station_call", "call_pattern", "call_pos")),
        ("trip_feeds", _UINT32), ("covered", c.c_uint32),
    ]


class _Places(c.Structure):
    _fields_ = [
        *((name, _INT32) for name in ("walk_of", "walk_to", "walk_min", "walk_mode")),
        ("utc_offset", _INT16),
    ]


class _Found(c.Structure):
    _fields_ = [("minutes", c.c_int16 * TIERS), ("dep", c.c_int16 * TIERS), ("direct", c.c_int16),
                ("hop", (c.c_int32 * 4) * TIERS * TIERS)]


@cache
def _library() -> c.CDLL:
    """librouter.so next to router.c; built on first use where the image didn't bring one."""
    source = Path(__file__).with_name("router.c")
    library = source.with_name("librouter.so")
    if not library.exists() or library.stat().st_mtime < source.stat().st_mtime:
        compiler = shutil.which("cc") or shutil.which("gcc")
        if compiler is None:
            raise RuntimeError("librouter.so is missing and there is no C compiler to build it")
        with tempfile.TemporaryDirectory(dir=source.parent) as tmp:
            built = Path(tmp) / library.name
            subprocess.run(
                [compiler, "-O3", "-shared", "-fPIC", "-o", built, source, "-lm"], check=True)
            built.replace(library)
    lib = c.CDLL(str(library))
    lib.search_day.argtypes = [
        c.POINTER(_Net), c.POINTER(_Places), c.c_int, c.c_int, c.c_int, c.c_void_p, c.c_void_p]
    lib.count_reached.argtypes = [c.POINTER(c.c_void_p), c.c_int, c.c_int]
    lib.write_answer.argtypes = [
        c.POINTER(_Net), c.c_int, c.POINTER(_Places), c.POINTER(c.c_void_p), _INT32, c.c_char_p,
        c.c_void_p, c.c_void_p, c.c_long]
    lib.write_answer.restype = c.c_long
    return lib


def _pointers(arrays: list) -> c.Array:
    return (c.c_void_p * len(arrays))(*(c.addressof(a) for a in arrays))


class Timetable:
    def __init__(self, path: Path) -> None:
        with path.open("rb") as f:
            # Pages come from the file as they are needed, shared with its disk cache.
            self._map = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_COPY)
        if self._map[:8] != MAGIC:
            raise ValueError(f"{path} is not a timetable this server can read")
        (size,) = struct.unpack("<q", self._map[8:16])
        header = json.loads(self._map[16:16 + size])
        self._base = 16 + size
        self.version: str = header["version"]
        self.stations: int = header["stations"]
        self.dates: list[str] = header["dates"]
        self._covered: list[int] = header["covered"]
        self._nets = (_Net * len(header["days"]))()
        for net, arrays, covered in zip(
                self._nets, header["days"], header["covered"], strict=True):
            net.stations, net.covered = self.stations, covered
            net.patterns = arrays["pattern_time"][1]
            self._point(net, arrays)
        self._places = _Places()
        self._point(self._places, header["places"])
        modes, places = header["walk_modes"], self._places
        # A walk in an answer is a number in this list: [to, minutes, mode].
        self.walks = [
            [places.walk_to[i], places.walk_min[i], modes[places.walk_mode[i]]]
            for i in range(header["places"]["walk_to"][1])
        ]
        self._name_at = self._pointer(_INT32, header["name_at"])
        self._names = self._pointer(c.c_char_p, header["names"])

    def _pointer(self, kind, at: list[int]):
        address = c.addressof(c.c_char.from_buffer(self._map, self._base)) if at[1] else 0
        return c.cast(address + at[0] if address else None, kind)

    def _point(self, struct_, arrays: dict[str, list[int]]) -> None:
        kinds = dict(struct_._fields_)
        for name, at in arrays.items():
            setattr(struct_, name, self._pointer(kinds[name], at))

    def _search(self, origin: int, run=map):
        lib, n = _library(), self.stations
        found = [(_Found * n)() for _ in self._nets]
        hours = [(c.c_uint8 * (n * TIERS * 24))() for _ in self._nets]

        def one(day: int) -> int:
            trains = TIERS if day < len(self.dates) else 1  # rare trains run on different dates
            return lib.search_day(
                self._nets[day], self._places, origin, CHANGE_MIN, trains, found[day], hours[day])

        if any(run(one, range(len(self._nets)))):
            raise MemoryError("journey search")
        return found, hours

    def count_reached(self, origin: int) -> int:
        """The number of stations with a journey from `origin`."""
        found, _ = self._search(origin)
        return _library().count_reached(_pointers(found), len(found), self.stations)

    def answer(self, origin: int, run=map) -> "Answer":
        """`run` is a map() that may search the days at the same time."""
        found, hours = self._search(origin, run)
        covered = (c.c_uint32 * self.stations)()
        size = 1 << 20
        while True:
            out = c.create_string_buffer(size)
            written = _library().write_answer(
                self._nets, len(self.dates), self._places, _pointers(found),
                self._name_at, self._names,
                covered, out, size)
            if written != -2 or size > 1 << 27:
                break
            size *= 2
        if written < 0:
            raise MemoryError("journey answer")
        head = json.dumps({"version": self.version, "origin": origin, "walks": self.walks})
        body = head[:-1].encode() + b',"to":' + out.raw[:written] + b"}"
        return Answer(
            zlib.compress(body, 5, wbits=31),
            zlib.compress(b"".join(bytes(h) for h in hours[:len(self.dates)]), 1),
            [[f.direct for f in day] for day in found[:len(self.dates)]],
            list(covered),
            self,
        )


class Answer:
    """One start's journeys as the website gets them, and what `details` needs."""

    def __init__(
        self, body: bytes, hours: bytes, direct: list, covered: list, timetable: Timetable,
    ) -> None:
        self.gzipped = body
        self.timetable = timetable
        self._hours, self._direct, self._covered = hours, direct, covered

    def details(self, station: int) -> dict:
        """How often it runs: the website asks for it when a journey is opened.

        Counted over the days that the timetables behind the journey include."""
        t = self.timetable
        days = [d for d in range(len(t.dates)) if self._covered[station] >> d & 1]
        hours = zlib.decompress(self._hours)
        row = TIERS * 24
        by_day = {d: hours[(d * t.stations + station) * row:][:row] for d in days}
        histograms: dict[str, dict[str, list[int]]] = {}
        below = None
        for tier in range(1, TIERS + 1):
            rows = {
                t.dates[d]: [sum(h[k * 24 + hour] for k in range(tier)) for hour in range(24)]
                for d, h in by_day.items()
            }
            # Left out: a tier without departures, or equal to the one below.
            if rows != below and any(any(h) for h in rows.values()):
                histograms[str(tier)] = rows
                below = rows
        active = [t.dates[d] for d, h in by_day.items() if any(h)]
        direct = [self._direct[d][station] for d in days]
        direct_days, total = sum(n > 0 for n in direct), sum(direct)
        per_active_day = round(total / direct_days, 1) if direct_days else None
        return {
            "direct_per_day": round(per_active_day or 0),
            "histogram_by_trains": histograms or None,
            "frequency": {
                "requested_sample_days": len(t.dates), "sample_days": len(days),
                "available_days": len(active), "direct_days": direct_days, "direct_trips": total,
                "direct_per_active_day": per_active_day,
                "weekly_direct_estimate": round(total * 7 / len(days)) if total else None,
                "availability": "coverage_limited" if len(days) < 3
                else "year_round" if len(active) == len(days) else "limited",
                "active_months": list(dict.fromkeys(MONTHS[int(d[5:7]) - 1] for d in active)),
            },
        }


class Router:
    """The journeys of a data directory. Follows the weekly switch to a new data set."""

    def __init__(self, data_dir: Path, remembered: int = 200) -> None:
        self._path = data_dir / "timetable.bin"
        self._remembered = remembered
        self._pool = ThreadPoolExecutor(os.process_cpu_count() or 1, "search")
        self._lock = Lock()
        self._loaded: tuple[tuple, Timetable] | None = None
        self._answers: OrderedDict[int, Answer] = OrderedDict()

    def timetable(self) -> Timetable | None:
        try:
            stat = self._path.stat()
        except FileNotFoundError:
            return None
        key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
        with self._lock:
            if self._loaded is None or self._loaded[0] != key:
                self._loaded = (key, Timetable(self._path))
                self._answers.clear()
            return self._loaded[1]

    def answer(self, timetable: Timetable, origin: int) -> Answer:
        with self._lock:
            known = self._answers.get(origin)
            if known and known.timetable is timetable:
                self._answers.move_to_end(origin)
                return known
        answer = timetable.answer(origin, self._pool.map)
        with self._lock:
            if self._loaded and self._loaded[1] is timetable:
                self._answers[origin] = answer
                while len(self._answers) > self._remembered:
                    self._answers.popitem(last=False)
        return answer
