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
from collections import Counter, OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from pathlib import Path
from threading import Lock, Thread, get_native_id

MAGIC = b"OSETT002"
TIERS = 3
CHANGE_MIN = 10
# Bits of the kinds of trains in the timetable: long-distance, the regional ones among the
# main timetables (feeds.toml [feeds]), and the local ones ([local]).
LONG_DISTANCE, MAIN_REGIONAL, LOCAL = 1, 2, 4
MAIN_NETWORK = LONG_DISTANCE | MAIN_REGIONAL
REGIONAL = MAIN_REGIONAL | LOCAL
ALL_KINDS = MAIN_NETWORK | LOCAL
# A whole city asks for all its stations at once (Paris: 6).
MAX_SEARCHES_PER_VISITOR = 8
MAX_SEARCHES = 24
KEEP_COUNTS = 20
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

_INT32, _INT16, _UINT32 = (c.POINTER(t) for t in (c.c_int32, c.c_int16, c.c_uint32))


class _Net(c.Structure):
    _fields_ = [
        ("stations", c.c_int32), ("patterns", c.c_int32),
        *((name, _INT32) for name in (
            "pattern_stop", "stops", "pattern_trip", "trip_name", "pattern_time", "pattern_kind")),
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


def _return_memory() -> None:
    """Each search needs some big arrays for a moment. By default glibc keeps them, in pieces,
    and the server grew to 850 MB: always take blocks over 256 KB from the system and give
    them back."""
    try:
        c.CDLL(None).mallopt(-3, 256 * 1024)  # M_MMAP_THRESHOLD
    except AttributeError:
        pass  # not glibc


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
    _return_memory()
    lib.search_day.argtypes = [
        c.POINTER(_Net), c.POINTER(_Places), c.c_int, c.c_int, c.c_int, c.c_int,
        c.c_void_p, c.c_void_p]
    lib.count_reached.argtypes = [c.POINTER(c.c_void_p), c.c_int, c.c_int]
    lib.write_answer.argtypes = [
        c.POINTER(_Net), c.c_int, c.POINTER(_Places), c.POINTER(c.c_void_p), _INT32, c.c_char_p,
        c.c_void_p, c.c_void_p, c.c_void_p, c.c_long]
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

    def _search(self, origin: int, run=map, kinds: int = ALL_KINDS):
        lib, n = _library(), self.stations
        found = [(_Found * n)() for _ in self._nets]
        hours = [(c.c_uint8 * (n * TIERS * 24))() for _ in self._nets]

        def one(day: int) -> int:
            trains = TIERS if day < len(self.dates) else 1  # rare trains run on different dates
            return lib.search_day(
                self._nets[day], self._places, origin, CHANGE_MIN, trains, kinds,
                found[day], hours[day])

        if any(run(one, range(len(self._nets)))):
            raise MemoryError("journey search")
        return found, hours

    def count_reached(self, origin: int, kinds: int = ALL_KINDS) -> int:
        """The number of stations with a journey from `origin`."""
        found, _ = self._search(origin, kinds=kinds)
        return _library().count_reached(_pointers(found), len(found), self.stations)

    def answer(self, origin: int, run=map, kinds: int = ALL_KINDS) -> "Answer":
        """`run` is a map() that may search the days at the same time."""
        found, hours = self._search(origin, run, kinds)
        covered = (c.c_uint32 * self.stations)()
        direct = (c.c_int16 * (self.stations * len(self.dates)))()
        size = 1 << 20
        while True:
            out = c.create_string_buffer(size)
            written = _library().write_answer(
                self._nets, len(self.dates), self._places, _pointers(found),
                self._name_at, self._names,
                covered, direct, out, size)
            if written != -2 or size > 1 << 27:
                break
            size *= 2
        if written < 0:
            raise MemoryError("journey answer")
        head = json.dumps({"version": self.version, "origin": origin, "walks": self.walks})
        body = head[:-1].encode() + b',"to":' + out.raw[:written] + b"}"
        return Answer(
            zlib.compress(body, 4, wbits=31),
            b"".join([*hours[:len(self.dates)], direct]), bytes(covered), self,
        )


class Answer:
    """One start's journeys as the website gets them, and what `details` needs."""

    def __init__(self, body: bytes, counts: bytes, covered: bytes, timetable: Timetable) -> None:
        self.gzipped = body
        self.timetable = timetable
        self._counts: bytes | None = counts
        self._covered = covered
        self._packed = False

    def pack(self) -> None:
        """Make the counts small for keeping. Takes longer than the answer may wait."""
        if self._counts and not self._packed:
            self._counts, self._packed = zlib.compress(self._counts, 1), True

    def has_counts(self) -> bool:
        return self._counts is not None

    def drop_counts(self) -> None:
        self._counts = None

    def size(self) -> int:
        return len(self.gzipped) + len(self._counts or b"") + len(self._covered)

    def details(self, station: int) -> dict:
        """How often it runs: the website asks for it when a journey is opened.

        Counted over the days that the timetables behind the journey include."""
        t = self.timetable
        (covered,) = struct.unpack_from("<I", self._covered, station * 4)
        days = [d for d in range(len(t.dates)) if covered >> d & 1]
        counts, packed = self._counts, self._packed
        counts = zlib.decompress(counts) if packed else counts
        row = TIERS * 24
        by_day = {d: counts[(d * t.stations + station) * row:][:row] for d in days}
        direct_at = len(t.dates) * t.stations * row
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
        direct = [
            struct.unpack_from("<h", counts, direct_at + 2 * (d * t.stations + station))[0]
            for d in days]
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


class Busy(Exception):
    """Too many searches at once. Better a quick no than a server that hangs for everyone."""


class Router:
    """The journeys of a data directory. Follows the weekly switch to a new data set."""

    def __init__(
        self, data_dir: Path, remembered_bytes: int = 80_000_000,
        on_new_timetable: Callable[[], list[int]] = list,
    ) -> None:
        """`on_new_timetable` names the starts to work out before anybody asks."""
        self._starts_to_prepare = on_new_timetable
        self._path = data_dir / "timetable.bin"
        self._remembered_bytes = remembered_bytes
        self._pool = ThreadPoolExecutor(os.process_cpu_count() or 1, "search")
        self._packer = ThreadPoolExecutor(1, "pack")
        self._lock = Lock()
        self._loaded: tuple[tuple, Timetable] | None = None
        self._answers: OrderedDict[tuple[int, int], Answer] = OrderedDict()
        self._size = 0
        self._searching: Counter[str] = Counter()  # visitor -> searches right now

    def timetable(self) -> Timetable | None:
        try:
            stat = self._path.stat()
        except FileNotFoundError:
            return None
        key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
        with self._lock:
            if self._loaded is None or self._loaded[0] != key:
                timetable = Timetable(self._path)
                self._loaded = (key, timetable)
                self._answers.clear()
                self._size = 0
                Thread(target=self._prepare, args=(timetable,), daemon=True).start()
            return self._loaded[1]

    def answer(
        self, timetable: Timetable, origin: int, kinds: int = ALL_KINDS, visitor: str = "",
        counts: bool = False,
    ) -> Answer:
        """`counts`: for `details`, which most remembered answers can't give any more.
        Raises Busy when this visitor, or everyone together, asks for too much at once."""
        key = (origin, kinds)
        with self._lock:
            known = self._answers.get(key)
            if known and known.timetable is timetable and (known.has_counts() or not counts):
                self._answers.move_to_end(key)
                return known
            if (self._searching.total() >= MAX_SEARCHES
                    or self._searching[visitor] >= MAX_SEARCHES_PER_VISITOR):
                raise Busy
            self._searching[visitor] += 1
        try:
            answer = timetable.answer(origin, self._pool.map, kinds)
        finally:
            with self._lock:
                self._searching[visitor] -= 1
                if not self._searching[visitor]:
                    del self._searching[visitor]
        self._packer.submit(self._keep, key, answer)
        return answer

    def _keep(self, key: tuple[int, int], answer: Answer) -> None:
        answer.pack()
        with self._lock:
            if self._loaded is None or self._loaded[1] is not answer.timetable:
                return
            old = self._answers.pop(key, None)
            self._answers[key] = answer
            self._size += answer.size() - (old.size() if old else 0)
            # Only the last starts keep their counts: more than half of the memory.
            for other in list(self._answers.values())[:-KEEP_COUNTS]:
                if other.has_counts():
                    self._size -= other.size()
                    other.drop_counts()
                    self._size += other.size()
            while self._size > self._remembered_bytes:
                _, dropped = self._answers.popitem(last=False)
                self._size -= dropped.size()

    def _prepare(self, timetable: Timetable) -> None:
        os.setpriority(os.PRIO_PROCESS, get_native_id(), 19)  # only this thread, on Linux
        for origin in self._starts_to_prepare():
            with self._lock:
                if self._loaded is None or self._loaded[1] is not timetable:
                    return  # a newer timetable went live
                if (origin, ALL_KINDS) in self._answers:
                    continue
            answer = timetable.answer(origin)
            answer.drop_counts()
            self._keep((origin, ALL_KINDS), answer)
