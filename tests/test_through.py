from pipeline.models import StopTime, Trip
from pipeline.through import join_through_services


def _trip(tid, train, *stops):
    return Trip(
        trip_id=tid,
        train=train,
        stops=[StopTime(station=s, arr=a, dep=d) for s, a, d in stops],
    )


def test_joins_split_through_service():
    a = _trip("A", "RJX 19929", ("kufstein", 600, 600), ("hegyeshalom", 700, 702))
    b = _trip("B", "RJX 19929", ("hegyeshalom", 700, 715), ("budapest", 760, 760))
    out = join_through_services([a, b])
    assert len(out) == 1
    t = out[0]
    assert t.trip_id == "A+B"
    assert [s.station for s in t.stops] == ["kufstein", "hegyeshalom", "budapest"]
    # boundary stop keeps A's arrival and B's departure
    assert (t.stops[1].arr, t.stops[1].dep) == (700, 715)


def test_does_not_mutate_inputs():
    a = _trip("A", "RJX 1", ("x", 0, 0), ("y", 60, 60))
    b = _trip("B", "RJX 1", ("y", 60, 70), ("z", 120, 120))
    join_through_services([a, b])
    assert len(a.stops) == 2 and len(b.stops) == 2


def test_unnumbered_label_not_joined():
    a = _trip("A", "EC", ("x", 0, 0), ("y", 60, 60))
    b = _trip("B", "EC", ("y", 60, 70), ("z", 120, 120))
    assert len(join_through_services([a, b])) == 2


def test_label_mismatch_not_joined():
    a = _trip("A", "RJX 1", ("x", 0, 0), ("y", 60, 60))
    b = _trip("B", "RJX 2", ("y", 60, 70), ("z", 120, 120))
    assert len(join_through_services([a, b])) == 2


def test_gap_out_of_range_not_joined():
    a = _trip("A", "RJX 1", ("x", 0, 0), ("y", 60, 60))
    early = _trip("B", "RJX 1", ("y", 55, 58), ("z", 120, 120))  # departs before A arrives
    late = _trip("C", "RJX 1", ("y", 120, 121), ("z", 180, 180))  # 61 min gap
    assert len(join_through_services([a, early])) == 2
    assert len(join_through_services([a, late])) == 2


def test_return_trip_not_joined():
    # Out+return share the label and the terminus; the revisit guard must reject.
    out_ = _trip("A", "ICE 82", ("frankfurt", 0, 0), ("paris", 240, 240))
    ret = _trip("B", "ICE 82", ("paris", 240, 270), ("frankfurt", 510, 510))
    assert len(join_through_services([out_, ret])) == 2


def test_equal_gap_ambiguity_skipped():
    a = _trip("A", "RJX 1", ("x", 0, 0), ("y", 60, 60))
    b1 = _trip("B1", "RJX 1", ("y", 60, 70), ("z", 120, 120))
    b2 = _trip("B2", "RJX 1", ("y", 60, 70), ("w", 130, 130))
    assert len(join_through_services([a, b1, b2])) == 3


def test_smaller_gap_wins_unambiguously():
    a = _trip("A", "RJX 1", ("x", 0, 0), ("y", 60, 60))
    near = _trip("B", "RJX 1", ("y", 60, 65), ("z", 120, 120))
    far = _trip("C", "RJX 1", ("y", 60, 90), ("w", 150, 150))
    out = join_through_services([a, near, far])
    joined = next(t for t in out if "+" in t.trip_id)
    assert joined.trip_id == "A+B"
    assert len(out) == 2  # A+B, plus C untouched


def test_three_segment_chain_joins_fully():
    a = _trip("A", "RJX 134", ("venezia", 0, 0), ("tarvisio", 100, 100))
    b = _trip("B", "RJX 134", ("tarvisio", 100, 110), ("villach", 150, 150))
    c = _trip("C", "RJX 134", ("villach", 150, 155), ("klagenfurt", 190, 190))
    out = join_through_services([a, b, c])
    assert len(out) == 1
    assert [s.station for s in out[0].stops] == [
        "venezia",
        "tarvisio",
        "villach",
        "klagenfurt",
    ]


def _db(tid, train, *stops):
    trip = _trip(tid, train, *stops)
    trip.feeds = ["db_fern"]
    return trip


def test_db_ec_pieces_join_under_different_names():
    # Zürich-München is three db_fern trips; the numbered name wins.
    a = _db("A", "EC", ("zuerich", 0, 0), ("margrethen", 77, 77))
    b = _db("B", "EC 88", ("margrethen", 77, 79), ("lindau", 96, 96))
    c = _db("C", "ECE 88", ("lindau", 96, 98), ("muenchen", 210, 210))
    out = join_through_services([a, b, c])
    assert [(t.train, t.stops[-1].station) for t in out] == [("EC 88", "muenchen")]


def test_db_ec_pieces_stay_apart_when_several_fit_or_in_other_feeds():
    a = _db("A", "EC", ("como", 0, 0), ("zuerich", 60, 60))
    b = _db("B", "EC 7", ("zuerich", 60, 63), ("bregenz", 150, 150))
    c = _db("C", "EC 9", ("zuerich", 60, 64), ("basel", 120, 120))
    assert len(join_through_services([a, b, c])) == 3
    b.feeds = a.feeds = ["sbb"]
    assert len(join_through_services([a, b])) == 2


def test_db_ec_trains_with_different_numbers_or_mixed_feeds_stay_apart():
    a = _db("A", "EC 170", ("praha", 0, 0), ("hamburg", 60, 60))
    b = _db("B", "EC 396", ("hamburg", 60, 64), ("koebenhavn", 300, 300))
    assert len(join_through_services([a, b])) == 2
    b.train = "EC"
    a.feeds = ["sbb", "db_fern"]
    assert len(join_through_services([a, b])) == 2


def _from(feed, trip):
    return trip.model_copy(update={"feeds": [feed]})


def test_halves_that_run_together_across_the_border_are_one_train():
    german = _from(
        "db", _trip("a", "RJ", ("Berlin", 0, 0), ("Schandau", 100, 102), ("Decin", 120, 120))
    )
    czech = _from(
        "cz", _trip("b", "rj 172", ("Schandau", 102, 102), ("Decin", 120, 124), ("Praha", 200, 200))
    )
    (joined,) = join_through_services([german, czech])
    assert [s.station for s in joined.stops] == ["Berlin", "Schandau", "Decin", "Praha"]
    assert (joined.train, joined.stops[2].arr, joined.stops[2].dep) == ("rj 172", 120, 124)
    pieces = [  # the Czech feed cuts its own train too
        _from("cz", _trip("b1", "rj 172", ("Schandau", 102, 102), ("Decin", 120, 120))),
        _from("cz", _trip("b2", "rj 172", ("Decin", 124, 124), ("Praha", 200, 200))),
    ]
    assert [t.stops for t in join_through_services([german, *pieces])] == [joined.stops]
    late = _from(
        "cz", _trip("b", "rj 172", ("Schandau", 107, 107), ("Decin", 125, 129), ("Praha", 200, 200))
    )
    assert len(join_through_services([german, late])) == 2  # five minutes apart: another train


def test_a_train_listed_by_two_feeds_counts_once():
    whole = _from(
        "dk", _trip("a", "RJ", ("Praha", 0, 0), ("Berlin", 240, 245), ("Padborg", 500, 500))
    )
    part = _from("db", _trip("b", "RJ", ("Berlin", 244, 244), ("Padborg", 500, 500)))
    assert join_through_services([part, whole]) == [whole]
    same_feed = _from("dk", part)
    assert len(join_through_services([same_feed, whole])) == 2
