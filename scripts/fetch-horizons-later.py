#!/usr/bin/env python3
"""
JPL's planets and moons far past 2100, to compare the later checkpoints (src/data/checkpoints-2100-2500.bin) with
(core/tests/later.rs). Writes test/fixtures/horizons-later.json.

Planets: the barycenters of their systems from the Sun's center, DE441. Moons: from their planet's center, the JPL satellite
ephemeris of each, as far as it goes (Horizons refuses a later date: those are left out). Around each year four instants,
some days apart, so that a moon is not met at one place of its orbit only. Times are TDB, s from J2000; m.

Usage:  python3 scripts/fetch-horizons-later.py
Only a generic User-Agent is sent; no personal information.
"""
import json
import pathlib
import re
import urllib.parse
import urllib.request

UA = {"User-Agent": "sendit-ephemeris-fetch/1.0"}
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
OUT = pathlib.Path(__file__).resolve().parent.parent / "test/fixtures/horizons-later.json"
YEARS = [2050, 2100, 2150, 2190, 2250, 2300, 2400, 2499]
OFFSETS = [0.0, 3.3, 11.9, 29.4]  # days
BODIES = [
    ("mercury", "1", "10"), ("venus", "2", "10"), ("earth", "3", "10"), ("mars", "4", "10"), ("jupiter", "5", "10"),
    ("saturn", "6", "10"), ("uranus", "7", "10"), ("neptune", "8", "10"), ("pluto", "9", "10"),
    ("moon", "301", "399"), ("phobos", "401", "499"), ("deimos", "402", "499"), ("io", "501", "599"), ("europa", "502", "599"), ("ganymede", "503", "599"), ("callisto", "504", "599"),
    ("mimas", "601", "699"), ("enceladus", "602", "699"), ("tethys", "603", "699"), ("dione", "604", "699"), ("rhea", "605", "699"),
    ("titan", "606", "699"), ("iapetus", "608", "699"), ("miranda", "705", "799"), ("titania", "703", "799"), ("oberon", "704", "799"),
    ("triton", "801", "899"), ("charon", "901", "999"),
]


def fetch(body, center, jds):
    q = {"format": "json", "COMMAND": f"'{body}'", "OBJ_DATA": "'NO'", "MAKE_EPHEM": "'YES'", "EPHEM_TYPE": "'VECTORS'",
         "CENTER": f"'500@{center}'", "REF_SYSTEM": "'ICRF'", "REF_PLANE": "'FRAME'", "OUT_UNITS": "'KM-S'", "VEC_TABLE": "'1'",
         "VEC_CORR": "'NONE'", "CSV_FORMAT": "'YES'", "TIME_TYPE": "'TDB'", "TLIST": " ".join(f"'{j}'" for j in jds)}
    with urllib.request.urlopen(urllib.request.Request(API + "?" + urllib.parse.urlencode(q), headers=UA), timeout=120) as r:
        text = json.load(r)["result"]
    m = re.search(r"\$\$SOE\n(.*?)\$\$EOE", text, re.S)
    if not m:
        return None, text
    return [[float(x) * 1000 for x in row.split(",")[2:5]] for row in m.group(1).strip().split("\n")], text


out = []
for name, body, center in BODIES:
    states, missing = [], []
    for y in YEARS:
        jds = [2451545.0 + (y - 2000) * 365.25 + d for d in OFFSETS]
        got, text = fetch(body, center, jds)
        if got is None or len(got) != len(jds):
            why = [line for line in text.split("\n") if "No ephemeris" in line or "rror" in line]
            missing.append(y)
            print(name, y, (why or [text[-200:]])[0].strip())
            continue
        states += [[y, (jd - 2451545.0) * 86400.0, *p] for jd, p in zip(jds, got)]
    out.append({"id": name, "horizonsId": body, "center": center, "missingYears": missing, "states": states})
    print(name, len(states))
OUT.write_text("{\n \"source\": \"JPL Horizons API: DE441, and the JPL satellite ephemerides\",\n"
               " \"description\": \"[year, t (s TDB from J2000), x, y, z (m, ICRF)]: planets' system barycenters from the Sun, moons from their planet\",\n"
               " \"bodies\": [\n" + ",\n".join("  " + json.dumps(b) for b in out) + "\n ]\n}\n")
