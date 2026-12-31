"""Clean up station display names that feeds publish with codes, caps or suffixes."""

import re

# Everything a feed appends to the real name: FlixTrain's product, DB's S-Bahn
# and country codes, SNCF's hall numbers, and the word "station" itself.
# "(Gr)" border points and "(Oder)"-style qualifiers carry meaning and stay.
_SUFFIX = re.compile(
    r"\s*\((?:FlixTrain|S|CH|CZ|PL|SLO|I|FR|LU)\)$|\s+Hall \d+ - \d+$|\s+(?:st|stazione)$"
)
_STAZIONE_DI = re.compile(r"^.*, Stazione di ")  # "Bologna, Stazione di Bologna Centrale"

_SPELLING = {
    r"\bKoebenhavn": "København", r"\bRoedekro\b": "Rødekro",
    r"\bMuenchen\b": "München", r"\bZuerich\b": "Zürich", r"\bGeneve\b": "Genève",
}
_KEEP_UPPER = {"HB", "AV"}
_LOWER = {"A", "AL", "DEGLI", "DEI", "DEL", "DELLA", "DELLE", "DI"}
_GRAVE = {"A'": "À", "E'": "È", "I'": "Ì", "O'": "Ò", "U'": "Ù"}


def _from_caps(name: str) -> str:
    """ "S.DONA' DI PIAVE" -> "S.Donà di Piave" """
    name = name.replace("C.LE", "CENTRALE")
    name = re.sub(r"[AEIOU]'(?=\s|$)", lambda m: _GRAVE[m[0]], name)
    words = [
        w if w in _KEEP_UPPER else w.lower() if i and w in _LOWER else w.title()
        for i, w in enumerate(name.split())
    ]
    return " ".join(words).replace(" D'", " d'")


def clean_name(name: str) -> str:
    """The display name without feed artefacts; station_names.toml entries win over it."""
    name = _SUFFIX.sub("", _STAZIONE_DI.sub("", name))
    if name.isupper():
        name = _from_caps(name)
    for wrong, right in _SPELLING.items():
        name = re.sub(wrong, right, name)
    return name
