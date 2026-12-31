from pipeline.network import hub_links


def _station(id, lon):
    return {"id": id, "lat": 50.0, "lon": lon}


def _trip(*stops):
    return {"stops": [{"station": s} for s in stops]}


def test_tracks_join_hubs_without_shortcuts_and_leave_no_hub_alone():
    hubs = [_station(id, lon) for id, lon in [("A", 8), ("B", 10), ("C", 12), ("D", 14)]]
    stations = [*hubs, _station("small", 9), _station("suburb", 12.1)]
    slow = [_trip("A", "small", "B", "suburb")] * 5
    express = [_trip("A", "C")] * 5  # same corridor as A-B-C
    rare = [_trip("C", "D")]  # the only train to D
    assert hub_links(stations, hubs, [slow + express + rare]) == [
        ["A", "B"],
        ["B", "C"],
        ["C", "D"],
    ]
