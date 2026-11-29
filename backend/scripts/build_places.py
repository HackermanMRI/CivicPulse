"""Build app/data/bd_places.json: districts and their thanas/upazilas for the profile location dropdowns.

Source: the npm package bangladesh-geo-data 4.0.9 (MIT licence), files dist/data/districts.json, upazilas.json and
thanas.json. Unpack it anywhere (npm pack bangladesh-geo-data@4.0.9 && tar xzf ...) and run:

    python -m scripts.build_places /path/to/package/dist/data

Corrections checked against the metropolitan police lists on Wikipedia (29 Nov 2026):
- Rajshahi (RMP): 4 thanas in the package; RMP has had 12 since 2018.
- Barishal (BMP): the package's names don't match BMP's 8 thanas.
- Rangpur (RpMP): "Tukuria" is not an RpMP thana; Hajirhat is.
A city thana with the same name as an upazila of its district (for example Paba) is kept once, as the upazila.
Police "sub-district" entries are kept only when no upazila of the district has the same name (for example
Ashulia). Ids are stable: upazilas keep their package number (1-495), city and other thanas use 1000 + the package
thana number, and hand-added thanas start at 2000. Never renumber: users' saved locations point at these ids.
"""
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "app" / "data" / "bd_places.json"

# Hand-entered city thanas (English, Bangla), replacing the package's list for these districts.
REPLACE = {
    "Rajshahi": [("Boalia", "বোয়ালিয়া"), ("Rajpara", "রাজপাড়া"), ("Motihar", "মতিহার"), ("Shah Makhdum", "শাহ মখদুম"),
                 ("Chandrima", "চন্দ্রিমা"), ("Kashiadanga", "কাশিয়াডাঙ্গা"), ("Katakhali", "কাটাখালী"),
                 ("Belpukur", "বেলপুকুর"), ("Airport", "এয়ারপোর্ট"), ("Karnahar", "কর্ণহার"), ("Damkura", "দামকুড়া"),
                 ("Paba", "পবা")],
    "Barishal": [("Kotwali", "কোতোয়ালি"), ("Airport", "এয়ারপোর্ট"), ("Kawnia", "কাউনিয়া"), ("Bandar", "বন্দর"),
                 ("Rupatali", "রূপাতলী"), ("Barishal University", "বরিশাল বিশ্ববিদ্যালয়"), ("Char Monai", "চরমোনাই"),
                 ("Kashipur", "কাশিপুর")],
}
RENAME = {("Rangpur", "Tukuria"): ("Hajirhat", "হাজিরহাট")}


def plain(en: str, bn: str) -> tuple[str, str]:
    """Drop the police "Model" tag ("Mirpur Model" -> "Mirpur"): people name the area, not the station grade."""
    return re.sub(r"\s+Model\b", "", en).strip(), re.sub(r"\s*মডেল", "", bn).strip()


def norm(name: str) -> str:
    return re.sub(r"\b(model|sadar|thana|upazila)\b|[^a-z]", "", name.lower())


def build(data_dir: Path) -> dict:
    districts = json.loads((data_dir / "districts.json").read_text())
    upazilas = json.loads((data_dir / "upazilas.json").read_text())
    thanas = json.loads((data_dir / "thanas.json").read_text())
    num = lambda s: int(s.split("-")[1])  # "dis-01" -> 1
    out = []
    next_hand = 2000
    for d in sorted(districts, key=lambda d: d["name"]):
        ups = [u for u in upazilas if u["districtId"] == d["id"]]
        up_names = {norm(u["name"]) for u in ups}
        city, other = [], []
        if d["name"] in REPLACE:
            for en, bn in REPLACE[d["name"]]:
                if norm(en) not in up_names:
                    city.append({"id": next_hand, "en": en, "bn": bn, "type": "city_thana"})
                next_hand += 1
        for t in thanas:
            if t["districtId"] != d["id"] or t["type"] == "rural":
                continue
            en, bn = RENAME.get((d["name"], t["name"]), (t["name"], t["nameBn"]))
            if norm(en) in up_names:
                continue
            if t["type"] == "metropolitan":
                if d["name"] not in REPLACE:
                    city.append({"id": 1000 + num(t["id"]), "en": en, "bn": bn, "type": "city_thana"})
            else:
                other.append({"id": 1000 + num(t["id"]), "en": en, "bn": bn, "type": "thana"})
        rural = [{"id": num(u["id"]), "en": u["name"], "bn": u["nameBn"], "type": "upazila"} for u in ups]
        for p in city + rural + other:
            p["en"], p["bn"] = plain(p["en"], p["bn"])
        places = sorted(city, key=lambda p: p["en"]) + sorted(rural + other, key=lambda p: p["en"])
        names = [p["en"] for p in places]
        assert len(names) == len(set(names)), f"duplicate place name in {d['name']}"
        out.append({"id": num(d["id"]), "en": d["name"], "bn": d["nameBn"], "places": places})
    ids = [p["id"] for d in out for p in d["places"]]
    assert len(ids) == len(set(ids)), "place ids must be unique"
    assert len(out) == 64
    return {"source": "bangladesh-geo-data 4.0.9 (MIT) with corrections; see scripts/build_places.py",
            "districts": out}


if __name__ == "__main__":
    doc = build(Path(sys.argv[1]))
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")
    n = sum(len(d["places"]) for d in doc["districts"])
    print(f"wrote {OUT} ({len(doc['districts'])} districts, {n} places, {OUT.stat().st_size // 1024} KB)")
