# Wrocław data pro widget PID Odjezdy

GitHub Action každou noc stáhne jízdní řád MPK Wrocław (GTFS z wroclaw.pl/open-data),
převede ho na malé JSONy a zveřejní je na GitHub Pages. Scriptable widget je pak čte.

- `stops.json` – seznam zastávek
- `d/<YYYYMMDD>/<zastávka>.json` – odjezdy ze zastávky v daný den
- `t/<0-255>.json` – trasy spojů

Wrocław nemá veřejné live API s odjezdy, takže časy jsou podle jízdního řádu.
Live polohy vozů si widget bere přímo z mapy MPK (mpk.wroc.pl/bus_position).

Repo musí být veřejné a v Settings → Pages musí být Source = „GitHub Actions“.
