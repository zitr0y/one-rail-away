import pytest

from pipeline.names import clean_name


@pytest.mark.parametrize(("raw", "clean"), [
    ("Paris Gare de Lyon Hall 1 - 2", "Paris Gare de Lyon"),
    ("Bologna, Stazione di Bologna Centrale", "Bologna Centrale"),
    ("BOLOGNA C.LE", "Bologna Centrale"),
    ("Hamburg-Altona(S)", "Hamburg-Altona"),
    ("ZUG(CH)", "Zug"),
    ("Udine stazione", "Udine"),
    ("Koebenhavns Lufthavn st", "Københavns Lufthavn"),
    ("Darmstadt Central Station (FlixTrain)", "Darmstadt Central Station"),
    ("S.DONA' DI PIAVE", "S.Donà di Piave"),
    ("CAPO D'ORLANDO-NASO", "Capo d'Orlando-Naso"),
    ("ZUERICH HB", "Zürich HB"),
    # Unchanged: qualifiers, border points, look-alikes.
    ("Frankfurt(Oder)", "Frankfurt(Oder)"),
    ("Aachen Süd(Gr)", "Aachen Süd(Gr)"),
    ("Bratislava hl.st.", "Bratislava hl.st."),
    ("Les Geneveys-sur-Coffrane", "Les Geneveys-sur-Coffrane"),
])
def test_clean_name(raw, clean):
    assert clean_name(raw) == clean
