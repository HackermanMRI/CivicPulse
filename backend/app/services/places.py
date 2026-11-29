"""Bangladesh districts and their thanas/upazilas, for the optional public profile location ("Mirpur, Dhaka").

The list is static data shipped with the app (app/data/bd_places.json, built by scripts/build_places.py), so a
location is always a real district/place pair: never free text. Ids are stable; saved profiles point at them.
"""
import json
from functools import lru_cache
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data" / "bd_places.json"


@lru_cache(maxsize=1)
def places_doc() -> dict:
    return json.loads(DATA.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def _index() -> tuple[dict, dict]:
    districts, places = {}, {}
    for d in places_doc()["districts"]:
        districts[d["id"]] = d
        for p in d["places"]:
            places[p["id"]] = (p, d["id"])
    return districts, places


def check(district_id: int | None, place_id: int | None) -> str | None:
    """None when the pair is allowed, otherwise the reason (shown to the person)."""
    districts, places = _index()
    if district_id is None:
        return "Choose a district first." if place_id is not None else None
    if district_id not in districts:
        return "Choose a district from the list."
    if place_id is not None and places.get(place_id, (None, None))[1] != district_id:
        return "Choose a thana or upazila of that district."
    return None


def location(district_id: int | None, place_id: int | None) -> dict | None:
    """What the profile shows. None when no district is set (the location is optional)."""
    districts, places = _index()
    d = districts.get(district_id)
    if d is None:
        return None
    p = places.get(place_id, (None, None))[0] if place_id is not None else None
    return {"district_id": d["id"], "place_id": p["id"] if p else None,
            "district_en": d["en"], "district_bn": d["bn"],
            "place_en": p["en"] if p else None, "place_bn": p["bn"] if p else None,
            "label_en": f"{p['en']}, {d['en']}" if p else d["en"],
            "label_bn": f"{p['bn']}, {d['bn']}" if p else d["bn"]}


def find(district_en: str, place_en: str | None = None) -> tuple[int, int | None]:
    """Ids by English name (used by the DEMO seed)."""
    for d in places_doc()["districts"]:
        if d["en"] == district_en:
            if place_en is None:
                return d["id"], None
            for p in d["places"]:
                if p["en"] == place_en:
                    return d["id"], p["id"]
    raise KeyError(f"{place_en}, {district_en} is not in bd_places.json")
