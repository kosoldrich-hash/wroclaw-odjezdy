#!/usr/bin/env python3
"""Převede wrocławský GTFS jízdní řád na malé JSON soubory pro Scriptable widget.

Zdroj: portál Otwarte Dane Wrocław (open-data.cui.wroclaw.pl/hdb/ft/6/). Město tam dává
víc souborů „OtwartyWroclaw_rozklad_jazdy_GTFS_DDMMYYYY“ (platnost od data v názvu).
Pro každý den se použije nejnovější soubor, ve kterém pro ten den jezdí spoje.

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

PORTAL = "https://open-data.cui.wroclaw.pl/hdb/ft/6/"
TZ = ZoneInfo("Europe/Warsaw")
DAYS_BACK, DAYS_AHEAD = 1, 4
BUCKETS = 256
OUT = sys.argv[1] if len(sys.argv) > 1 else "out"
UA = {"User-Agent": "wroclaw-odjezdy-widget/1.0 (+https://github.com/kosoldrich-hash/wroclaw-odjezdy)"}
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
TYPE_ORDER = [1, 2, 0, 11, 3, 4, 7, 6, 5, 12]


def fetch(url, timeout=180):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def portal_files():
    """[(YYYYMMDD, url)] z tabulky souborů na portálu, od nejnovějšího."""
    html = fetch(PORTAL, 60).decode("utf-8", "ignore")
    files = {}
    for row in re.split(r"<tr[\s>]", html):
        m = re.search(r"GTFS_(\d{2})(\d{2})(\d{4})", row)
        h = re.search(r'href="([^"]*download[^"]*)"', row)
        if m and h:
            files.setdefault(m.group(3) + m.group(2) + m.group(1), urllib.parse.urljoin(PORTAL, h.group(1)))
    return sorted(files.items(), reverse=True)


def load_zip(data):
    zf = zipfile.ZipFile(io.BytesIO(data))
    if not any(n.endswith("stop_times.txt") for n in zf.namelist()):
        raise ValueError("ZIP bez GTFS")
    return zf


def read_csv(zf, name):
    names = {n.split("/")[-1]: n for n in zf.namelist()}
    if name not in names:
        return []
    with zf.open(names[name]) as f:
        return list(csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig", newline="")))


def nice(s):
    """„PL. GRUNWALDZKI“ → „Pl. Grunwaldzki“ (jen u názvů psaných celé velkými)."""
    s = s.strip()
    return s.title() if s and s == s.upper() and any(c.isalpha() for c in s) else s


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


def active_services(zf, dates):
    active = defaultdict(set)
    for c in read_csv(zf, "calendar.txt"):
        start = dt.datetime.strptime(c["start_date"], "%Y%m%d").date()
        end = dt.datetime.strptime(c["end_date"], "%Y%m%d").date()
        for d in dates:
            if start <= d <= end and c.get(WEEKDAYS[d.weekday()]) == "1":
                active[d].add(c["service_id"])
    for c in read_csv(zf, "calendar_dates.txt"):
        d = dt.datetime.strptime(c["date"], "%Y%m%d").date()
        if d in dates:
            if c["exception_type"] == "1":
                active[d].add(c["service_id"])
            elif c["exception_type"] == "2":
                active[d].discard(c["service_id"])
    return active


class Builder:
    def __init__(self):
        self.groups = {}
        self.route_list, self.route_idx = [], {}
        self.deps = defaultdict(lambda: defaultdict(list))
        self.trip_out = [dict() for _ in range(BUCKETS)]
        self.n_trips = 0

    def add_feed(self, zf, tag, day_services):
        """day_services: {date: set(service_id)} – dny, pro které se má použít tento soubor."""
        stops = {s["stop_id"]: s for s in read_csv(zf, "stops.txt")}
        routes = {r["route_id"]: r for r in read_csv(zf, "routes.txt")}
        trips = {t["trip_id"]: t for t in read_csv(zf, "trips.txt")}

        def stop_name(sid):
            s = stops.get(sid)
            if not s:
                return sid
            if s.get("parent_station") and s["parent_station"] in stops:
                return nice(stops[s["parent_station"]]["stop_name"])
            return nice(s["stop_name"])

        stop_key = {}
        for sid, s in stops.items():
            name = stop_name(sid)
            key = stop_key[sid] = slug(name)
            if s.get("location_type", "0") not in ("", "0"):
                continue
            g = self.groups.setdefault(key, {"name": name, "lat": [], "lon": [], "types": set(), "lines": set()})
            try:
                g["lat"].append(float(s["stop_lat"]))
                g["lon"].append(float(s["stop_lon"]))
            except (KeyError, ValueError):
                pass

        by_trip = defaultdict(list)
        for st in read_csv(zf, "stop_times.txt"):
            t = st.get("departure_time") or st.get("arrival_time")
            if t:
                by_trip[st["trip_id"]].append((int(st["stop_sequence"]), st["stop_id"], to_min(t), st.get("pickup_type", "")))

        def ridx(rid):
            k = tag + "|" + rid
            if k not in self.route_idx:
                r = routes.get(rid, {})
                color = (r.get("route_color") or "").strip()
                self.route_idx[k] = len(self.route_list)
                self.route_list.append([
                    (r.get("route_short_name") or r.get("route_long_name") or rid).strip(),
                    basic_type(r.get("route_type", "3")),
                    ("#" + color.upper()) if re.fullmatch(r"[0-9A-Fa-f]{6}", color) else None,
                ])
            return self.route_idx[k]

        for tid, rows in by_trip.items():
            trip = trips.get(tid)
            if not trip:
                continue
            days = [d for d, svc in day_services.items() if trip["service_id"] in svc]
            if not days:
                continue
            rows.sort()
            out_tid = tag + ":" + tid
            ri = ridx(trip["route_id"])
            rname, rtype, _ = self.route_list[ri]
            headsign = nice(trip.get("trip_headsign") or "") or stop_name(rows[-1][1])
            for i, (_, sid, m, pickup) in enumerate(rows):
                key = stop_key.get(sid)
                if key not in self.groups:
                    continue
                self.groups[key]["types"].add(rtype)
                self.groups[key]["lines"].add(rname)
                if i == len(rows) - 1 or pickup == "1":
                    continue  # konečná / nenastupuje se
                pf = (stops.get(sid, {}).get("platform_code") or "").strip() or None
                for d in days:
                    self.deps[d][key].append([m, ri, headsign, out_tid, pf])
            self.trip_out[bucket(out_tid)][out_tid] = [[stop_name(sid), m, stop_key.get(sid)] for _, sid, m, _ in rows]
            self.n_trips += 1

    def write(self, dates):
        def dump(path, obj):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))

        os.makedirs(OUT, exist_ok=True)
        stop_rows = []
        for key, g in sorted(self.groups.items(), key=lambda kv: kv[1]["name"]):
            if not g["lines"] or not g["lat"]:
                continue
            stop_rows.append([
                g["name"], key,
                round(sum(g["lat"]) / len(g["lat"]), 5), round(sum(g["lon"]) / len(g["lon"]), 5),
                [t for t in TYPE_ORDER if t in g["types"]],
                sorted(g["lines"], key=lambda x: (len(x), x))[:14],
            ])
        dump(os.path.join(OUT, "stops.json"), stop_rows)

        written = []
        for d in dates:
            if not self.deps[d]:
                continue
            ds = d.strftime("%Y%m%d")
            written.append(ds)
            for key, rows in self.deps[d].items():
                rows.sort(key=lambda r: r[0])
                used = sorted({r[1] for r in rows})
                remap = {o: n for n, o in enumerate(used)}
                dump(os.path.join(OUT, "d", ds, key + ".json"),
                     {"r": [self.route_list[o] for o in used], "d": [[r[0], remap[r[1]], r[2], r[3], r[4]] for r in rows]})
        for b in range(BUCKETS):
            dump(os.path.join(OUT, "t", f"{b}.json"), self.trip_out[b])
        dump(os.path.join(OUT, "meta.json"), {
            "generated": dt.datetime.now(TZ).isoformat(timespec="seconds"),
            "dates": written, "stops": len(stop_rows), "trips": self.n_trips,
        })
        with open(os.path.join(OUT, "index.html"), "w") as f:
            f.write("<meta charset=utf-8><p>Data pro widget Wrocław. <a href=meta.json>meta.json</a></p>")
        return stop_rows, written


def main():
    today = dt.datetime.now(TZ).date()
    dates = [today + dt.timedelta(days=i) for i in range(-DAYS_BACK, DAYS_AHEAD + 1)]

    local = os.environ.get("GTFS_FILE")
    if local:
        candidates = [(today.strftime("%Y%m%d"), None)]
    else:
        files = portal_files()
        print("na portálu:", len(files), "souborů, nejnovější", [f for f, _ in files[:6]])
        last = dates[-1].strftime("%Y%m%d")
        newer = [f for f in files if f[0] <= last]
        # soubory platné od data v rozsahu + pár starších (mohou ještě platit)
        older = [f for f in newer if f[0] < dates[0].strftime("%Y%m%d")][:3]
        candidates = [f for f in newer if f[0] >= dates[0].strftime("%Y%m%d")] + older

    builder = Builder()
    remaining = set(dates)
    for tag, url in candidates:  # od nejnovějšího
        if not remaining:
            break
        try:
            zf = load_zip(open(local, "rb").read() if local else fetch(url))
        except Exception as e:  # noqa: BLE001
            print("  x", tag, url, e)
            continue
        active = active_services(zf, sorted(remaining))
        use = {d: active[d] for d in remaining if active[d]}
        print("  ", tag, "→ dny:", sorted(d.isoformat() for d in use))
        if use:
            builder.add_feed(zf, tag, use)
            remaining -= set(use)

    if today in remaining:
        raise SystemExit("Pro dnešek není platný jízdní řád – nic nezveřejňuji (zůstanou předchozí data)")
    stop_rows, written = builder.write(dates)
    print("hotovo:", len(stop_rows), "zastávek,", builder.n_trips, "spojů, dny", written)


if __name__ == "__main__":
    main()
