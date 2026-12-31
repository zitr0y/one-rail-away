from pipeline.network import main_links


def _station(id, lon, n_routes=20):
    return {
        "id": id,
        "lat": 50.0,
        "lon": lon,
        "n_routes": n_routes,
        "n_dest": 1,
        "is_capital": False,
    }


def _trip(*stops):
    return {"stops": [{"station": s, "arr": t, "dep": t} for s, t in stops]}


def test_links_join_big_stations_and_skip_small_stops_and_shortcuts():
    # A, B, C lie 143 km apart; "small" is on the way, "suburb" belongs to C
    stations = [
        _station("A", 8),
        _station("small", 9, 2),
        _station("B", 10),
        _station("C", 12),
        _station("suburb", 12.1, 5),
    ]
    slow = [_trip(("A", 0), ("small", 60), ("B", 120), ("suburb", 180))] * 6
    express = [_trip(("A", 0), ("C", 120))] * 6  # same corridor as A-B-C
    assert main_links(stations, [slow + express]) == [["A", "B", False], ["B", "C", True]]
    assert main_links(stations, [slow[:5]]) == []  # too few trains
