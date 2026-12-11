#!/usr/bin/env python3
"""Převede wrocławský GTFS jízdní řád na malé JSON soubory pro Scriptable widget.

Výstup (složka out/):
  meta.json                 – kdy se generovalo, pro které dny jsou data
  stops.json                – [[název, klíč, lat, lon, [typy], [linky]], ...]
  d/<YYYYMMDD>/<klíč>.json  – odjezdy ze zastávky v daný den
                              {"r": [[linka, typ, barva]], "d": [[minuta, iLinky, cíl, tripId, nástupiště]]}
                              minuta = minuty od půlnoci daného dne (může být > 1440)
  t/<0-255>.json            – trasy spojů {tripId: [[zastávka, minuta, klíč], ...]}
"""
import csv
import datetime as dt
import io
import json
import os
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from zoneinfo import ZoneInfo

# zdroje v pořadí: přímý ZIP, nebo stránka/API, ve které se hledají odkazy na .zip
GTFS_SOURCES = [
    os.environ.get("GTFS_URL", ""),
    "https://api.open-data.cui.wroclaw.pl/od2/6/",
    "https://open-data.cui.wroclaw.pl/hdb/ft/6/",
    "https://www.wroclaw.pl/open-data/87b09b32-f076-4475-8ec9-6020ed1f9ac0/OtwartyWroclaw_rozklad_jazdy_GTFS.zip",
    "https://files.mobilitydatabase.org/mdb-980/latest.zip",
]
TZ = ZoneInfo("Europe/Warsaw")
DAYS_BACK, DAYS_AHEAD = 1, 4
BUCKETS = 256
OUT = sys.argv[1] if len(sys.argv) > 1 else "out"
UA = {"User-Agent": "Mozilla/5.0 (gtfs-widget-builder)"}


def fetch(url, timeout=120):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def download_gtfs():
    local = os.environ.get("GTFS_FILE")
    if local:
        return open(local, "rb").read()
    queue, seen = [u for u in GTFS_SOURCES if u], set()
    while queue:
        u = queue.pop(0)
        if u in seen or len(seen) > 25:
            continue
        seen.add(u)
        try:
            data = fetch(u)
        except Exception as e:  # noqa: BLE001
            print("  x", u, e)
            continue
        if data[:2] == b"PK":
            try:
                names = zipfile.ZipFile(io.BytesIO(data)).namelist()
                if any(n.endswith("stop_times.txt") for n in names):
                    print("GTFS z", u, len(data), "B")
                    return data
            except zipfile.BadZipFile:
                pass
            print("  x", u, "ZIP bez GTFS")
            continue
        text = data.decode("utf-8", "ignore").replace("\\/", "/")
        links = []
        # tabulka souborů na portálu: řádek <tr> s názvem GTFS souboru a odkazem „Pobierz“
        rows = []
        for row in re.split(r"<tr[\s>]", text):
            m = re.search(r"GTFS_(\d{2})(\d{2})(\d{4})", row)
            if m and ".zip" in row:
                hrefs = re.findall(r'href="([^"]+)"', row)
                rows.append((m.group(3) + m.group(2) + m.group(1), hrefs))
        for _, hrefs in sorted(rows, reverse=True):
            links += [urllib.parse.urljoin(u, h.replace("&amp;", "&")) for h in hrefs]
        # jinak přímé odkazy na .zip
        for l in re.findall(r"""[^"'\s<>()]+?\.zip""", text):
            if "gtfs" in l.lower() or "rozklad" in l.lower():
                links.append(urllib.parse.urljoin(u, l))
        print("  .", u, "->", len(links), "odkazu", links[:3])
        queue = links + queue
    raise SystemExit("Nepodařilo se stáhnout GTFS")


def read_csv(zf, name):
    names = {n.split("/")[-1]: n for n in zf.namelist()}
    if name not in names:
        return []
    with zf.open(names[name]) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        return list(csv.DictReader(text))


def slug(s):
    s = unicodedata.normalize("NFD", s.replace("ł", "l").replace("Ł", "L"))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "x"


def bucket(trip_id):
    h = 0
    for ch in trip_id:
        h = (h * 31 + ord(ch)) & 0xFFFFFFFF
    return h % BUCKETS


def basic_type(t):
    try:
        t = int(t)
    except ValueError:
        return 3
    if t < 100:
        return t
    if 900 <= t < 1000:
        return 0
    if 400 <= t < 500:
        return 1
    if 100 <= t < 200:
        return 2
    if t == 800:
        return 11
    if 1000 <= t < 1300:
        return 4
    return 3


def to_min(hms):
    p = hms.strip().split(":")
    return int(p[0]) * 60 + int(p[1])


def main():
    zf = zipfile.ZipFile(io.BytesIO(download_gtfs()))

    stops = {s["stop_id"]: s for s in read_csv(zf, "stops.txt")}
    routes = {r["route_id"]: r for r in read_csv(zf, "routes.txt")}
    trips = {t["trip_id"]: t for t in read_csv(zf, "trips.txt")}

    # --- kalendář ---
    today = dt.datetime.now(TZ).date()
    dates = [today + dt.timedelta(days=i) for i in range(-DAYS_BACK, DAYS_AHEAD + 1)]
    active = defaultdict(set)  # date -> service_ids
    for c in read_csv(zf, "calendar.txt"):
        start = dt.datetime.strptime(c["start_date"], "%Y%m%d").date()
        end = dt.datetime.strptime(c["end_date"], "%Y%m%d").date()
        for d in dates:
            wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][d.weekday()]
            if start <= d <= end and c.get(wd) == "1":
                active[d].add(c["service_id"])
    for c in read_csv(zf, "calendar_dates.txt"):
        d = dt.datetime.strptime(c["date"], "%Y%m%d").date()
        if d in dates:
            if c["exception_type"] == "1":
                active[d].add(c["service_id"])
            elif c["exception_type"] == "2":
                active[d].discard(c["service_id"])

    # --- skupiny zastávek podle názvu ---
    def stop_name(sid):
        s = stops.get(sid)
        if not s:
            return sid
        if s.get("parent_station") and s["parent_station"] in stops:
            return stops[s["parent_station"]]["stop_name"].strip()
        return s["stop_name"].strip()

    groups = {}  # key -> dict
    for sid, s in stops.items():
        if s.get("location_type", "0") not in ("", "0"):
            continue
        name = stop_name(sid)
        key = slug(name)
        g = groups.setdefault(key, {"name": name, "lat": [], "lon": [], "types": set(), "lines": set()})
        try:
            g["lat"].append(float(s["stop_lat"]))
            g["lon"].append(float(s["stop_lon"]))
        except (KeyError, ValueError):
            pass
    stop_key = {sid: slug(stop_name(sid)) for sid in stops}

    # --- stop_times ---
    by_trip = defaultdict(list)
    for st in read_csv(zf, "stop_times.txt"):
        t = st.get("departure_time") or st.get("arrival_time")
        if not t:
            continue
        by_trip[st["trip_id"]].append((int(st["stop_sequence"]), st["stop_id"], to_min(t), st.get("pickup_type", "")))
    print("tripů se zastávkami:", len(by_trip))
    cal = read_csv(zf, "calendar.txt")
    if cal:
        print("calendar:", min(c["start_date"] for c in cal), "-", max(c["end_date"] for c in cal))
    cd = read_csv(zf, "calendar_dates.txt")
    if cd:
        print("calendar_dates:", min(c["date"] for c in cd), "-", max(c["date"] for c in cd))
    print("aktivní služby:", {d.isoformat(): len(active[d]) for d in dates})
    if not active[today]:
        raise SystemExit("Jízdní řád neplatí pro dnešek – nic nezveřejňuji (zůstanou předchozí data)")

    route_list, route_idx = [], {}

    def ridx(rid):
        if rid not in route_idx:
            r = routes.get(rid, {})
            color = r.get("route_color", "").strip()
            route_idx[rid] = len(route_list)
            route_list.append([
                (r.get("route_short_name") or r.get("route_long_name") or rid).strip(),
                basic_type(r.get("route_type", "3")),
                ("#" + color.upper()) if re.fullmatch(r"[0-9A-Fa-f]{6}", color or "") else None,
            ])
        return route_idx[rid]

    deps = defaultdict(lambda: defaultdict(list))  # date -> key -> rows
    trip_out = [dict() for _ in range(BUCKETS)]
    used_trips = set()
    for tid, rows in by_trip.items():
        trip = trips.get(tid)
        if not trip:
            continue
        rows.sort()
        day_list = [d for d in dates if trip["service_id"] in active[d]]
        if not day_list:
            continue
        used_trips.add(tid)
        ri = ridx(trip["route_id"])
        rname, rtype, _ = route_list[ri]
        headsign = (trip.get("trip_headsign") or "").strip() or stop_name(rows[-1][1])
        for i, (_, sid, m, pickup) in enumerate(rows):
            key = stop_key.get(sid)
            if not key or key not in groups:
                continue
            groups[key]["types"].add(rtype)
            groups[key]["lines"].add(rname)
            if i == len(rows) - 1 or pickup == "1":
                continue  # konečná / nenastupuje se
            s = stops.get(sid, {})
            pf = (s.get("platform_code") or "").strip() or None
            for d in day_list:
                deps[d][key].append([m, ri, headsign, tid, pf])
        trip_out[bucket(tid)][tid] = [[stop_name(sid), m, stop_key.get(sid)] for _, sid, m, _ in rows]

    # --- zápis ---
    os.makedirs(OUT, exist_ok=True)
    TYPE_ORDER = [1, 2, 0, 11, 3, 4, 7, 6, 5, 12]

    def dump(path, obj):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))

    stop_rows = []
    for key, g in sorted(groups.items(), key=lambda kv: kv[1]["name"]):
        if not g["lines"] or not g["lat"]:
            continue
        lines = sorted(g["lines"], key=lambda x: (len(x), x))[:14]
        stop_rows.append([
            g["name"], key,
            round(sum(g["lat"]) / len(g["lat"]), 5), round(sum(g["lon"]) / len(g["lon"]), 5),
            [t for t in TYPE_ORDER if t in g["types"]], lines,
        ])
    dump(os.path.join(OUT, "stops.json"), stop_rows)

    for d in dates:
        ds = d.strftime("%Y%m%d")
        for key, rows in deps[d].items():
            rows.sort(key=lambda r: r[0])
            used = sorted({r[1] for r in rows})
            remap = {o: n for n, o in enumerate(used)}
            dump(os.path.join(OUT, "d", ds, key + ".json"),
                 {"r": [route_list[o] for o in used], "d": [[r[0], remap[r[1]], r[2], r[3], r[4]] for r in rows]})
    for b in range(BUCKETS):
        dump(os.path.join(OUT, "t", f"{b}.json"), trip_out[b])

    dump(os.path.join(OUT, "meta.json"), {
        "generated": dt.datetime.now(TZ).isoformat(timespec="seconds"),
        "dates": [d.strftime("%Y%m%d") for d in dates],
        "stops": len(stop_rows), "trips": len(used_trips),
    })
    with open(os.path.join(OUT, "index.html"), "w") as f:
        f.write("<meta charset=utf-8><p>Data pro widget Wrocław. <a href=meta.json>meta.json</a></p>")
    print("hotovo:", len(stop_rows), "zastávek,", len(used_trips), "spojů")


if __name__ == "__main__":
    main()
