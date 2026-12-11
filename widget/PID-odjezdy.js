// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: train;
// PID odjezdy – widget pro Scriptable (iOS)  v14
// Data: Praha = Golemio API (live) + seznam zastávek z data.pid.cz
//       Wrocław = jízdní řád MPK (GTFS převedený GitHub Action) + live polohy vozů z mpk.wroc.pl
//       Trasy (vyhledání spojení) = Transitous (api.transitous.org, MOTIS), Praha i Wrocław
//
// • Klepnutí na název zastávky ve widgetu → vyhledávání zastávky s našeptávačem (nahoře výběr Praha/Wrocław)
// • Klepnutí jinam → tabulka odjezdů (a tlačítko „Změnit zastávku“)
// • ➕ ve widgetu / „Přidat cíl“ v tabulce → trasa z vybrané zastávky do cíle (oblíbené cíle Domů a Práce)
// • Parametr widgetu (nepovinný):  Název;počet;linky   např.  Anděl;6;9,12,20
//   – Wrocław: před název dej „W:“, např.  W:Rynek;6
//   – prázdný název (např. „;6“) = použije zastávku vybranou ve vyhledávání
//   – widget „Cesta domů“: parametr  T:Domů  nebo  T:Práce  (nejbližší spojení z místa, kde jsi)

// ===== NASTAVENÍ =====
const API_KEY = "SEM_VLOZ_KLIC";
const DEFAULT_STOP = "Anděl";
const MINUTES_AHEAD = 60;
const WROCLAW_DATA = "https://kosoldrich-hash.github.io/wroclaw-odjezdy"; // adresa GitHub Pages s daty pro Wrocław
const UPDATE_REPO = "kosoldrich-hash/wroclaw-odjezdy";      // odkud se stahuje aktualizace (GitHub)
const UPDATE_BRANCH = "claude/project-thread-tli33q";
const UPDATE_FILE = "widget/PID-odjezdy.js";
const AUTO_UPDATE_DAYS = 7;                                // automatická aktualizace jednou za 7 dní (0 = vypnuto)
// =====================

const fm = FileManager.local();
const DIR = fm.documentsDirectory();
const SAVED_FILE = fm.joinPath(DIR, "pid-widget-zastavka.json");
const STOPS_FILE = fm.joinPath(DIR, "pid-zastavky-cache.json");
const WRO_STOPS_FILE = fm.joinPath(DIR, "wro-zastavky-cache.json");
const WRO_CACHE_DIR = fm.joinPath(DIR, "wro-odjezdy-cache");

const CITIES = {
  praha:   { name: "Praha",   wiki: "Coat_of_arms_of_Prague",          file: "Prague_CoA_CZ.svg", flag: "🇨🇿",
             lat: 50.08, lon: 14.43, bbox: [13.3, 49.4, 15.7, 50.65] },
  wroclaw: { name: "Wrocław", wiki: "Coat_of_arms_of_Wrocław",          file: "Herb_wroclaw.svg",  flag: "🇵🇱",
             lat: 51.11, lon: 17.03, bbox: [16.6, 50.9, 17.4, 51.3] }
};

const family = config.widgetFamily || "large";
const param = (args.widgetParameter || "").split(";").map(s => s.trim());
const defaultCount = { small: 3, medium: 3, large: 9, extraLarge: 9 }[family] || 9;   // widget nescrolluje → počet podle velikosti
let count = parseInt(param[1]) || defaultCount;
const lineFilter = param[2] ? param[2].split(",").map(s => s.trim().toUpperCase()) : null;

// ---------- Uložená zastávka ----------
function loadSaved() {
  try { if (fm.fileExists(SAVED_FILE)) return JSON.parse(fm.readString(SAVED_FILE)); } catch (e) {}
  return null;
}
function saveStop(stop) { fm.writeString(SAVED_FILE, JSON.stringify(stop)); }

function slug(s) {
  return String(s).replace(/ł/g, "l").replace(/Ł/g, "L").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

const ROUTE_PARAM = (param[0] || "").match(/^t(rasa)?\s*:\s*(.*)$/i);

function currentStop() {
  if (param[0] && !ROUTE_PARAM) {
    const m = param[0].match(/^w(roclaw|rocław)?\s*:\s*(.+)$/i);
    if (m) return { city: "wroclaw", name: m[2], key: slug(m[2]) };
    return { city: "praha", name: param[0] };
  }
  const s = loadSaved() || { name: DEFAULT_STOP };
  if (!s.city) s.city = "praha";
  return s;
}

// ---------- Znaky měst ----------
async function emblemData(city) {
  const file = fm.joinPath(DIR, "znak-" + city + ".png");
  if (fm.fileExists(file)) return fm.readImage(file);
  const c = CITIES[city];
  let img = null;
  try {
    const api = "https://en.wikipedia.org/w/api.php?action=query&prop=pageimages&pithumbsize=96&format=json&titles="
      + encodeURIComponent(c.wiki);
    const js = await new Request(api).loadJSON();
    const page = Object.values((js.query && js.query.pages) || {})[0];
    if (page && page.thumbnail) img = await new Request(page.thumbnail.source).loadImage();
  } catch (e) {}
  if (!img) {
    try { img = await new Request("https://commons.wikimedia.org/wiki/Special:FilePath/" + c.file + "?width=96").loadImage(); } catch (e) {}
  }
  if (img) fm.writeImage(file, img);
  return img;
}
async function emblemB64(city) {
  const img = await emblemData(city);
  return img ? "data:image/png;base64," + Data.fromPNG(img).toBase64String() : null;
}

// ---------- Barvy a ikony linek ----------
const METRO_COLORS = { A: "#00A562", B: "#F8B322", C: "#CF003D" };
const PALETTE = ["#E53935", "#8E24AA", "#3949AB", "#1E88E5", "#00897B", "#43A047", "#F4511E", "#6D4C41",
                 "#D81B60", "#5E35B1", "#039BE5", "#7CB342", "#FB8C00", "#00ACC1", "#546E7A", "#C2185B"];

function lineColor(route) {
  const name = String(route.short_name);
  if (route.color) return route.color;
  if (route.type === 1 && METRO_COLORS[name]) return METRO_COLORS[name];
  let h = 7;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 170;
}
// GTFS route_type → SF Symbol (s náhradou pro starší iOS)
const TYPE_ICONS = {
  0: ["tram.fill"], 1: ["tram.tunnel.fill", "tram.fill"], 2: ["train.side.front.car", "tram.fill"],
  3: ["bus.fill"], 4: ["ferry.fill", "drop.fill"], 7: ["cablecar.fill", "tram.fill"], 11: ["bus.doubledecker.fill", "bus.fill"]
};
const TYPE_NAMES = { 0: "tram", 1: "metro", 2: "train", 3: "bus", 4: "ferry", 7: "funicular", 11: "trolleybus" };
function sym(name) {
  try { const s = SFSymbol.named(name); if (s && s.image) return s; } catch (e) {}
  return null;
}
function typeIcon(type) {
  for (const n of (TYPE_ICONS[type] || ["bus.fill"])) {
    try { const s = SFSymbol.named(n); if (s && s.image) return s; } catch (e) {}
  }
  return null;
}

// ---------- Golemio API (Praha) ----------
async function callApi(query) {
  const url = "https://api.golemio.cz/v2/pid/departureboards?" + query
    + "&minutesAfter=" + MINUTES_AHEAD + "&limit=" + Math.min(count * 3, 100);
  const req = new Request(url);
  req.headers = { "X-Access-Token": API_KEY, "Accept": "application/json" };
  req.timeoutInterval = 15;
  const json = await req.loadJSON();
  return { status: req.response.statusCode, json };
}

async function fetchDeparturesPraha(stop) {
  let res;
  if (stop.ids && stop.ids.length) {
    res = await callApi(stop.ids.map(id => "ids=" + encodeURIComponent(id)).join("&"));
    if (res.status >= 400 && res.status !== 401) res = null; // záloha: dotaz podle názvu
  }
  if (!res) res = await callApi("names=" + encodeURIComponent(stop.apiName || stop.name));
  if (res.status === 401) throw new Error("Neplatný API klíč");
  if (res.status === 404) throw new Error("Zastávka nenalezena: " + stop.name);
  if (res.status >= 400) throw new Error("Chyba API " + res.status + ": " + JSON.stringify(res.json).slice(0, 200));
  return (res.json.departures || []).filter(d => !(d.trip && d.trip.is_canceled));
}

// ---------- Wrocław (jízdní řád z GitHub Pages) ----------
function ymd(date) { const f = new DateFormatter(); f.dateFormat = "yyyyMMdd"; return f.string(date); }
function ymdToDate(s) { return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)); }
function minToDate(svc, min) { const d = ymdToDate(svc); d.setMinutes(min); return d; } // setMinutes řeší i > 24 h

function checkWroConfig() {
  if (!WROCLAW_DATA) throw new Error("Doplň WROCLAW_DATA v NASTAVENÍ");
}

async function wroGet(path) {
  const req = new Request(WROCLAW_DATA + path);
  req.timeoutInterval = 20;
  const txt = await req.loadString();
  const st = req.response.statusCode;
  if (st === 404) return null;
  if (st >= 400) throw new Error("Wrocław data: chyba " + st);
  return JSON.parse(txt);
}

async function wroDay(svc, key) {
  if (!fm.fileExists(WRO_CACHE_DIR)) fm.createDirectory(WRO_CACHE_DIR, true);
  const file = fm.joinPath(WRO_CACHE_DIR, svc + "_" + key + ".json");
  if (fm.fileExists(file)) return JSON.parse(fm.readString(file));
  let data = await wroGet("/d/" + svc + "/" + encodeURIComponent(key) + ".json");
  if (!data) {
    const meta = await wroGet("/meta.json");
    if (!meta || !meta.dates.includes(svc)) throw new Error("Wrocław: chybí data na " + svc.slice(6) + "." + svc.slice(4, 6) + ". (neproběhla Action?)");
    data = { r: [], d: [] };
  }
  fm.writeString(file, JSON.stringify(data));
  return data;
}

function cleanWroCache() {
  try {
    if (!fm.fileExists(WRO_CACHE_DIR)) return;
    const keep = ymd(new Date(Date.now() - 2 * 864e5));
    for (const f of fm.listContents(WRO_CACHE_DIR)) if (f.slice(0, 8) < keep) fm.remove(fm.joinPath(WRO_CACHE_DIR, f));
  } catch (e) {}
}

async function fetchDeparturesWroclaw(stop) {
  checkWroConfig();
  cleanWroCache();
  const key = stop.key || slug(stop.name);
  const now = Date.now(), until = now + Math.max(MINUTES_AHEAD, 90) * 60000;
  const days = [-1, 0, 1].map(o => ymd(new Date(now + o * 864e5)));
  const out = [];
  for (const svc of days) {
    // zítřek stahuj jen kolem půlnoci
    if (svc === days[2] && minToDate(svc, 0).getTime() > until) continue;
    let data;
    try { data = await wroDay(svc, key); } catch (e) { if (svc === days[1]) throw e; else continue; }
    for (const [min, ri, headsign, tid, pf] of data.d) {
      const t = minToDate(svc, min);
      if (t.getTime() < now - 30000 || t.getTime() > until) continue;
      const [rn, rt, col] = data.r[ri];
      out.push({
        city: "wroclaw", svc,
        route: { short_name: rn, type: rt, color: col || null },
        trip: { id: tid, headsign, is_canceled: false },
        departure_timestamp: { scheduled: t.toISOString() },
        delay: { is_available: false },
        stop: { id: key, platform_code: pf },
        last_stop: null
      });
    }
  }
  out.sort((a, b) => depTime(a) - depTime(b));
  return out;
}

async function fetchDepartures(stop) {
  let deps = stop.city === "wroclaw" ? await fetchDeparturesWroclaw(stop) : await fetchDeparturesPraha(stop);
  if (lineFilter) deps = deps.filter(d => lineFilter.includes(String(d.route.short_name).toUpperCase()));
  return deps.slice(0, count + 1); // +1 = pozná, že jsou další odjezdy
}

const depTime = d => new Date(d.departure_timestamp.predicted || d.departure_timestamp.scheduled);
const delayMinutes = d => d.delay && d.delay.is_available ? Math.round((d.delay.seconds || 0) / 60) : null;
function hhmm(date) { const f = new DateFormatter(); f.dateFormat = "HH:mm"; return f.string(date); }

// ---------- Seznam zastávek (pro vyhledávání) ----------
async function loadStops() {
  if (fm.fileExists(STOPS_FILE)) {
    const age = Date.now() - fm.modificationDate(STOPS_FILE).getTime();
    if (age < 14 * 24 * 3600 * 1000) return JSON.parse(fm.readString(STOPS_FILE));
  }
  const req = new Request("https://data.pid.cz/stops/json/stops.json");
  req.timeoutInterval = 60;
  const data = await req.loadJSON();
  const TYPE_ORDER = ["metro", "train", "tram", "trolleybus", "bus", "ferry", "funicular"];
  const list = data.stopGroups.map(g => {
    const types = new Set(), lines = new Set(), ids = [];
    for (const s of g.stops || []) {
      for (const id of s.gtfsIds || []) ids.push(id);
      for (const l of s.lines || []) { types.add(l.type); lines.add(l.name); }
    }
    return {
      n: g.name, f: g.fullName || g.uniqueName || g.name, m: g.municipality || "",
      t: TYPE_ORDER.filter(t => types.has(t)),
      l: [...lines].sort((a, b) => a.localeCompare(b, "cs", { numeric: true })).slice(0, 14),
      ids, lat: g.avgLat, lon: g.avgLon
    };
  }).filter(s => s.ids.length);
  fm.writeString(STOPS_FILE, JSON.stringify(list));
  return list;
}

async function loadWroStops() {
  if (fm.fileExists(WRO_STOPS_FILE)) {
    const age = Date.now() - fm.modificationDate(WRO_STOPS_FILE).getTime();
    if (age < 3 * 24 * 3600 * 1000) return JSON.parse(fm.readString(WRO_STOPS_FILE));
  }
  checkWroConfig();
  const data = await wroGet("/stops.json");
  if (!data) throw new Error("Wrocław: seznam zastávek nenalezen");
  const list = data.map(([n, key, lat, lon, types, lines]) => ({
    n, f: n, m: "", t: types.map(t => TYPE_NAMES[t] || "bus"), l: lines, key, lat, lon
  }));
  fm.writeString(WRO_STOPS_FILE, JSON.stringify(list));
  return list;
}

async function getLocation() {
  try {
    Location.setAccuracyToHundredMeters();
    return await Promise.race([Location.current(), new Promise(r => Timer.schedule(5000, false, () => r(null)))]);
  } catch (e) { return null; }
}

function inCity(loc, city) {
  const b = CITIES[city].bbox;
  return loc && loc.longitude >= b[0] && loc.longitude <= b[2] && loc.latitude >= b[1] && loc.latitude <= b[3];
}

// ---------- Vyhledávání zastávky (našeptávač) ----------
async function pickStop() {
  const lists = {}, errors = {};
  try { lists.praha = await loadStops(); } catch (e) { lists.praha = []; errors.praha = e.message; }
  try { lists.wroclaw = await loadWroStops(); } catch (e) { lists.wroclaw = []; errors.wroclaw = e.message; }
  const loc = await getLocation();
  const cur = currentStop();
  let city = inCity(loc, "wroclaw") ? "wroclaw" : inCity(loc, "praha") ? "praha" : cur.city;

  const forHtml = {};
  for (const c of Object.keys(lists))
    forHtml[c] = lists[c].map(s => [s.n, s.m, s.t.join(","), s.l.join(", "), Math.round(s.lat * 1e5) / 1e5, Math.round(s.lon * 1e5) / 1e5]);
  const cities = {};
  for (const c of Object.keys(CITIES)) {
    const C = CITIES[c];
    cities[c] = { name: C.name, flag: C.flag, img: await emblemB64(c), lat: C.lat, lon: C.lon, bbox: C.bbox.join(","), err: errors[c] || null };
  }
  const html = pickerHtml(JSON.stringify(forHtml), JSON.stringify(cities), city,
    loc ? JSON.stringify([loc.latitude, loc.longitude]) : "null", cur.name);

  const wv = new WebView();
  await wv.loadHTML(html);
  const picked = wv.evaluateJavaScript("window.onPick = function(v){ completion(v); }; null", true);
  const closed = wv.present(true).then(() => null);
  const val = await Promise.race([picked, closed]);
  if (!val) return null;
  const [c, iStr] = String(val).split(":");
  const s = lists[c][+iStr];
  if (!s) return null;
  const stop = c === "wroclaw"
    ? { city: "wroclaw", name: s.n, key: s.key }
    : { city: "praha", name: s.n, apiName: s.f, ids: s.ids };
  saveStop(stop);
  await closed; // počká, až uživatel zavře okno
  return stop;
}

function pickerHtml(stopsJson, citiesJson, city, locJson, current) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--sub:#888;--line:#e5e5ea;--field:#f2f2f7;--acc:#007aff}
@media(prefers-color-scheme:dark){:root{--bg:#000;--fg:#fff;--sub:#8e8e93;--line:#2c2c2e;--field:#1c1c1e;--acc:#0a84ff}}
body{margin:0;font:16px -apple-system,system-ui;background:var(--bg);color:var(--fg)}
.top{position:sticky;top:0;background:var(--bg);padding:14px 14px 8px;border-bottom:1px solid var(--line);z-index:2}
.row1{display:flex;align-items:center;gap:10px;margin-bottom:10px}
h1{font-size:22px;margin:0;flex:1}
.cbtn{display:flex;align-items:center;gap:6px;background:var(--field);border-radius:12px;padding:6px 10px;font-weight:600;font-size:16px}
.cbtn img,.copt img{width:24px;height:28px;object-fit:contain}
.cbtn .fl,.copt .fl{font-size:22px}
.menu{display:none;position:absolute;right:14px;top:56px;background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.25);overflow:hidden;z-index:5;min-width:180px}
.menu.open{display:block}
.copt{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line);font-size:17px}
.copt:last-child{border-bottom:none}.copt.sel{font-weight:700}.copt .ck{margin-left:auto;color:var(--acc)}
input{width:100%;box-sizing:border-box;font-size:17px;padding:11px 14px;border-radius:12px;border:none;background:var(--field);color:var(--fg);outline:none}
.hint{font-size:12px;color:var(--sub);margin-top:6px}
.sec{font-size:13px;color:var(--sub);text-transform:uppercase;margin:16px 14px 4px}
.item{padding:11px 14px;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:center}
.item:active{background:var(--field)}
.ic{font-size:20px;width:52px;flex:none;text-align:center}
.nm{font-weight:600}.sb{font-size:13px;color:var(--sub);margin-top:2px}
.dist{margin-left:auto;font-size:13px;color:var(--sub);white-space:nowrap}
.back{color:var(--acc);padding:12px 14px;font-weight:600}
.done{padding:40px 20px;text-align:center;font-size:18px}
.err{padding:16px 14px;color:#e53935}
</style></head><body>
<div class="top"><div class="row1"><h1>Vyber zastávku</h1><div class="cbtn" id="cbtn" onclick="toggleMenu()"></div></div>
<div class="menu" id="menu"></div>
<input id="q" placeholder="Zastávka nebo adresa… (nyní: ${current.replace(/[<>"]/g, "")})" autocomplete="off" autocorrect="off">
<div class="hint">Napiš název zastávky, nebo ulici/adresu a vyber nejbližší zastávku.</div></div>
<div id="list"></div>
<${"script"}>
const ALL=${stopsJson}, CITIES=${citiesJson}, LOC=${locJson};
let CITY="${city}", S=[], N=[], NEAR=[];
const EMO={metro:"🚇",train:"🚆",tram:"🚋",trolleybus:"🚎",bus:"🚌",ferry:"⛴️",funicular:"🚡"};
const norm=s=>s.normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").replace(/ł/g,"l").toLowerCase();
const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmtD=d=>d<1000?Math.round(d/10)*10+" m":(d/1000).toFixed(1)+" km";
let ADDR=[], addrQ="", timer=null, view="search";

function emb(c){const x=CITIES[c];return x.img?'<'+'img src="'+x.img+'">':'<span class="fl">'+x.flag+'</span>';}
function setCity(c){CITY=c;S=ALL[c]||[];N=S.map(s=>norm(s[0]+" "+s[1]));
 NEAR=LOC?nearest(LOC[0],LOC[1],10).filter(n=>n.d<20000):[];
 document.getElementById("cbtn").innerHTML=emb(c)+esc(CITIES[c].name)+' ▾';
 document.getElementById("menu").innerHTML=Object.keys(CITIES).map(k=>'<div class="copt'+(k===c?' sel':'')+'" onclick="chooseCity(\\''+k+'\\')">'+emb(k)+esc(CITIES[k].name)+(k===c?'<span class="ck">✓</span>':'')+'</div>').join("");
 ADDR=[];addrQ="";view="search";render();}
function toggleMenu(){document.getElementById("menu").classList.toggle("open");}
function chooseCity(c){document.getElementById("menu").classList.remove("open");setCity(c);}

function row(i,dist){const s=S[i];const ic=(s[2]||"bus").split(",").slice(0,2).map(t=>EMO[t]||"🚏").join("");
 const muni=s[1]&&!s[0].startsWith(s[1])?s[1]+" · ":"";
 return '<div class="item" onclick="pick('+i+')"><div class="ic">'+ic+'</div><div><div class="nm">'+esc(s[0])+'</div><div class="sb">'+esc(muni+s[3])+'</div></div>'+(dist!=null?'<div class="dist">'+fmtD(dist)+'</div>':'')+'</div>';}

function nearest(lat,lon,n){const c=Math.cos(lat*Math.PI/180);
 return S.map((s,i)=>{const dx=(s[5]-lon)*c,dy=s[4]-lat;return{i,d:Math.sqrt(dx*dx+dy*dy)*111320};})
  .sort((a,b)=>a.d-b.d).slice(0,n);}

function addrRow(k){const a=ADDR[k];
 return '<div class="item" onclick="showAddr('+k+')"><div class="ic">🏠</div><div><div class="nm">'+esc(a.title)+'</div><div class="sb">'+esc(a.sub)+'</div></div><div class="dist">›</div></div>';}

function render(){ if(view!=="search")return;
 const raw=document.getElementById("q").value.trim(), q=norm(raw); let h="";
 if(CITIES[CITY].err) h+='<div class="err">⚠️ '+esc(CITIES[CITY].err)+'</div>';
 if(!q){ h+= NEAR.length ? '<div class="sec">📍 V okolí</div>'+NEAR.map(n=>row(n.i,n.d)).join("") : '<div class="sec">Začni psát</div>'; }
 else{
  const a=[],b=[];for(let i=0;i<N.length&&a.length<25;i++){const p=N[i].indexOf(q);if(p===0)a.push(i);else if(p>0&&b.length<25&&/[ ,.\\-]/.test(N[i][p-1]))b.push(i);}
  const r=a.concat(b).slice(0,15);
  if(r.length) h+='<div class="sec">🚏 Zastávky</div>'+r.map(i=>row(i)).join("");
  if(raw.length>=3){
   h+='<div class="sec">🏠 Adresy'+(addrQ!==raw?' – hledám…':'')+'</div>';
   if(addrQ===raw) h+= ADDR.length? ADDR.map((_,k)=>addrRow(k)).join("") : '<div class="item"><div class="sb">Žádná adresa nenalezena</div></div>';
  }
 }
 document.getElementById("list").innerHTML=h;}

async function searchAddr(raw){
 const C=CITIES[CITY], cityAtStart=CITY;
 try{
  const url="https://photon.komoot.io/api/?limit=6&lat="+C.lat+"&lon="+C.lon+"&bbox="+C.bbox+"&q="+encodeURIComponent(raw);
  const res=await fetch(url); const js=await res.json();
  if(document.getElementById("q").value.trim()!==raw||CITY!==cityAtStart) return;
  const seen=new Set();
  ADDR=(js.features||[]).map(f=>{const p=f.properties||{};
    const street=p.street?(p.street+(p.housenumber?" "+p.housenumber:"")):"";
    const title=p.name&&p.name!==p.street?p.name+(street?", "+street:""):(street||p.name||"");
    const sub=[p.district||p.locality,p.city||p.county].filter(Boolean).filter((v,i,arr)=>arr.indexOf(v)===i).join(", ");
    return{title,sub,lat:f.geometry.coordinates[1],lon:f.geometry.coordinates[0]};})
   .filter(a=>{const k=a.title+"|"+a.sub; if(!a.title||seen.has(k))return false; seen.add(k); return true;});
 }catch(e){ ADDR=[]; }
 addrQ=raw; render();}

function onInput(){ view="search"; render(); clearTimeout(timer);
 const raw=document.getElementById("q").value.trim();
 if(raw.length>=3) timer=setTimeout(()=>searchAddr(raw),450); }

function showAddr(k){ const a=ADDR[k]; view="addr";
 document.getElementById("q").blur();
 document.getElementById("list").innerHTML='<div class="back" onclick="view=\\'search\\';render()">‹ Zpět na hledání</div>'
  +'<div class="sec">Nejbližší zastávky k: '+esc(a.title)+'</div>'
  +nearest(a.lat,a.lon,12).map(n=>row(n.i,n.d)).join("");
 window.scrollTo(0,0);}

function pick(i){document.body.innerHTML='<div class="done">✅ Uloženo: <b>'+esc(S[i][0])+'</b> ('+esc(CITIES[CITY].name)+')<br><br><span style="color:var(--sub);font-size:15px">Zavři okno (vlevo nahoře). Widget se obnoví do pár minut.</span></div>';if(window.onPick)window.onPick(CITY+":"+i);}
document.getElementById("q").addEventListener("input",onInput);setCity(CITY);
setTimeout(()=>document.getElementById("q").focus(),300);
</${"script"}></body></html>`;
}

// ---------- HLEDÁNÍ TRASY (Transitous / MOTIS) ----------
const ROUTE_FILE = fm.joinPath(DIR, "pid-trasy.json");
const TRANSITOUS = "https://api.transitous.org/api/v6/plan";

function loadRouteState() {
  try { if (fm.fileExists(ROUTE_FILE)) { const s = JSON.parse(fm.readString(ROUTE_FILE)); s.fav = s.fav || {}; s.recent = s.recent || []; return s; } } catch (e) {}
  return { fav: {}, recent: [] };
}
function saveRouteState(s) { fm.writeString(ROUTE_FILE, JSON.stringify(s)); }

// GTFS route_type (i rozšířené typy) / MOTIS mode → základní typ, se kterým pracují ikony a barvy
function legType(l) {
  let t = l.routeType;
  if (t != null && t >= 100) {
    if (t === 800) t = 11;
    else if (t < 200) t = 2; else if (t < 300) t = 3; else if (t >= 400 && t < 500) t = 1;
    else if (t >= 700 && t < 800) t = 3; else if (t >= 900 && t < 1000) t = 0;
    else if (t >= 1000 && t < 1300) t = 4; else if (t >= 1300 && t < 1500) t = 7; else t = 3;
  }
  if (t != null && TYPE_NAMES[t]) return t;
  const m = l.mode || "";
  if (m === "SUBWAY" || m === "METRO") return 1;
  if (m === "TRAM") return 0;
  if (m === "FERRY") return 4;
  if (m === "FUNICULAR" || m === "AERIAL_LIFT" || m === "CABLE_CAR" || m === "AREAL_LIFT") return 7;
  if (/RAIL|SUBURBAN|LONG_DISTANCE/.test(m)) return 2;
  return 3;
}

function routeKey(lat, lon) { return lat.toFixed(6) + "," + lon.toFixed(6); }

async function planRoute(from, to, opts) {
  opts = opts || {};
  let url = TRANSITOUS + "?fromPlace=" + routeKey(from.lat, from.lon) + "&toPlace=" + routeKey(to.lat, to.lon)
    + "&detailedLegs=false&detailedTransfers=false&numItineraries=" + (opts.n || 5) + "&language=cs";
  if (opts.time) url += "&time=" + encodeURIComponent(opts.time);
  if (opts.arriveBy) url += "&arriveBy=true";
  if (opts.cursor) url += "&pageCursor=" + encodeURIComponent(opts.cursor);
  const req = new Request(url);
  req.headers = { "User-Agent": "PID-odjezdy-Scriptable/7 (+" + (WROCLAW_DATA || "scriptable.app") + ")", "Accept": "application/json" };
  req.timeoutInterval = 25;
  const txt = await req.loadString();
  const st = req.response.statusCode;
  let js = null;
  try { js = JSON.parse(txt); } catch (e) {}
  if (st === 429) throw new Error("Příliš mnoho hledání, zkus to za chvíli");
  if (st >= 400 || !js) throw new Error("Hledání spojení: chyba " + st + (js && js.error ? " – " + js.error : ""));

  const ms = s => s ? new Date(s).getTime() : null;
  const place = p => ({ name: p.name, time: ms(p.departure || p.arrival), sched: ms(p.scheduledDeparture || p.scheduledArrival), track: p.track || null, lat: p.lat, lon: p.lon });
  const its = (js.itineraries || []).map(it => ({
    dur: it.duration, start: ms(it.startTime), end: ms(it.endTime), transfers: it.transfers,
    legs: (it.legs || []).map(l => {
      if (!l.routeShortName && !l.tripId && ["WALK", "BIKE", "CAR", "RENTAL"].includes(l.mode))
        return { walk: true, dur: l.duration, dist: Math.round(l.distance || 0), from: l.from.name, to: l.to.name };
      const type = legType(l);
      const name = l.routeShortName || l.displayName || l.tripShortName || "?";
      const praha = inCity({ latitude: l.from.lat, longitude: l.from.lon }, "praha");
      const color = lineColor({ short_name: name, type, color: !praha && l.routeColor ? "#" + l.routeColor : null });
      const from = place(l.from), to = place(l.to);
      from.time = ms(l.startTime); from.sched = ms(l.scheduledStartTime);
      to.time = ms(l.endTime); to.sched = ms(l.scheduledEndTime);
      return {
        line: String(name), type, color, text: isLight(color) ? "#000" : "#fff", head: l.headsign || (l.tripTo && l.tripTo.name) || "",
        from, to, rt: !!l.realTime, cancelled: !!l.cancelled,
        stops: (l.intermediateStops || []).map(p => ({ name: p.name, time: ms(p.arrival || p.departure) }))
      };
    })
  }));
  return { its, next: js.nextPageCursor || null };
}

const firstRide = it => it.legs.find(l => !l.walk);

async function routeMessage(m, state) {
  const d = m.data || {};
  if (m.type === "plan") return await planRoute(d.from, d.to, d);
  if (m.type === "store") { Object.assign(state, d); saveRouteState(state); return { ok: true }; }
  if (m.type === "open") { Safari.open(d.url); return { ok: true }; }
  throw new Error("Neznámý požadavek");
}

const ROUTE_LOADING = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>:root{color-scheme:light dark}body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
font:17px -apple-system,system-ui;color:#8e8e93;background:#fff}@media(prefers-color-scheme:dark){body{background:#000}}
.sp{width:34px;height:34px;border:4px solid #8e8e9344;border-top-color:#007aff;border-radius:50%;animation:r .8s linear infinite;margin-bottom:14px}
@keyframes r{to{transform:rotate(360deg)}}</style></head><body><div class="sp"></div>Načítám zastávky a polohu…</body></html>`;

async function showRoute(preset) {
  // okno ukáže hned (s načítáním), data se doplní, až budou – dřív tu byla chvíli černá obrazovka
  const wv = new WebView();
  await wv.loadHTML(ROUTE_LOADING);
  let open = true;
  const closed = wv.present(true).then(() => { open = false; return null; });

  const state = loadRouteState();
  const stops = {};
  const pack = list => list.map(s => [s.n, s.m, s.t[0] || "bus", s.lat, s.lon]);
  const [praha, wroclaw, loc] = await Promise.all([
    loadStops().then(pack).catch(() => []),
    loadWroStops().then(pack).catch(() => []),
    getLocation()
  ]);
  stops.praha = praha; stops.wroclaw = wroclaw;
  if (!open) return;
  if (loc) { state.lastLoc = [loc.latitude, loc.longitude]; saveRouteState(state); }
  const cur = currentStop();
  const city = CITIES[cur.city] || CITIES.praha;
  preset = preset || {};
  if (preset.fromStop) {                         // ➕ z tabulky/widgetu: start = vybraná zastávka
    const list = cur.city === "wroclaw" ? stops.wroclaw : stops.praha;
    const s = list.find(x => x[0] === cur.name) || list.find(x => x[0].toLowerCase() === String(cur.name).toLowerCase());
    if (s) preset.from = { name: s[0], lat: s[3], lon: s[4] };
  }
  const D = {
    stops, loc: loc ? [loc.latitude, loc.longitude] : null, state, preset,
    center: loc ? [loc.latitude, loc.longitude] : [city.lat, city.lon], now: Date.now()
  };
  const data = JSON.stringify(D).replace(/</g, "\\u003c");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>${ROUTE_CSS}</style></head><body><div id="app"></div>
<${"script"}>window.onerror=function(m,u,l){document.body.innerHTML='<div style="padding:24px;color:#e53935;font:16px -apple-system">⚠️ Chyba: '+m+' (ř. '+l+')<br><br>Pošli prosím screenshot.</div>';};
(${routePage.toString()})(${data});</${"script"}></body></html>`;

  await wv.loadHTML(html);
  while (open) {
    const msg = await Promise.race([wv.evaluateJavaScript("window.__setWaiter(completion)", true), closed]);
    if (!msg || !open) break;
    let m;
    try { m = JSON.parse(msg); } catch (e) { continue; }
    let out;
    try { out = { id: m.id, data: await routeMessage(m, state) }; } catch (e) { out = { id: m.id, error: e.message }; }
    if (!open) break;
    try { await wv.evaluateJavaScript("window.__resp(" + JSON.stringify(JSON.stringify(out)) + ")", false); } catch (e) { break; }
  }
}

const ROUTE_CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--sub:#8e8e93;--line:#e5e5ea;--field:#f2f2f7;--acc:#007aff;--red:#e53935}
@media(prefers-color-scheme:dark){:root{--bg:#000;--fg:#fff;--line:#2c2c2e;--field:#1c1c1e;--acc:#0a84ff}}
body{margin:0;font:16px -apple-system,system-ui;background:var(--bg);color:var(--fg)}
.item,.it,.chip,.fld,.ctx,.btn,.seg,.back{-webkit-user-select:none;user-select:none}
input{-webkit-user-select:text;user-select:text}
.top{position:sticky;top:0;background:var(--bg);padding:14px 14px 10px;border-bottom:1px solid var(--line);z-index:3}
h1{font-size:22px;margin:0 0 10px}
.card{background:var(--field);border-radius:14px;display:flex;align-items:center}
.fields{flex:1}
.fld{display:flex;align-items:center;padding:11px 12px;gap:10px}
.fld+.fld{border-top:1px solid var(--line)}
.fld .lb{color:var(--sub);font-size:13px;width:46px;flex:none}
.fld .v{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fld .v.ph{color:var(--sub);font-weight:400}
.swap{font-size:22px;padding:0 14px;color:var(--acc)}
.seg{display:flex;background:var(--field);border-radius:10px;margin-top:10px;padding:2px}
.seg div{flex:1;text-align:center;padding:7px 0;border-radius:8px;font-size:14px;font-weight:600;color:var(--sub)}
.seg .on{background:var(--bg);color:var(--fg);box-shadow:0 1px 3px rgba(0,0,0,.15)}
input{width:100%;box-sizing:border-box;font-size:17px;padding:11px 14px;border-radius:12px;border:none;background:var(--field);color:var(--fg);outline:none;margin-top:8px}
.btn{display:block;background:var(--acc);color:#fff;text-align:center;font-weight:700;padding:12px;border-radius:12px;margin-top:10px}
.btn.off{opacity:.4}
.chips{display:flex;gap:8px;padding:10px 14px 0;flex-wrap:wrap}
.chip{background:var(--field);border-radius:16px;padding:7px 12px;font-size:14px;font-weight:600}
.sec{font-size:13px;color:var(--sub);text-transform:uppercase;margin:16px 14px 4px}
.item{padding:11px 14px;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:center}
.item:active,.it:active{background:var(--field)}
.ic{font-size:20px;width:30px;flex:none;text-align:center}
.nm{font-weight:600}.sb{font-size:13px;color:var(--sub);margin-top:2px}
.dist{margin-left:auto;font-size:13px;color:var(--sub);white-space:nowrap}
.back{color:var(--acc);font-weight:600;margin-bottom:8px}
.fld.act{background:color-mix(in srgb,var(--acc) 14%,transparent);border-radius:14px;box-shadow:inset 0 0 0 2px var(--acc)}
.fld.act .lb{color:var(--acc);font-weight:700}
.fld .qin{margin:0;padding:4px 0;background:transparent;border-radius:0;font-weight:600}
.hint{font-size:13px;color:var(--sub);margin-top:8px}.hint b{color:var(--acc)}
.ctx{display:flex;align-items:center;gap:10px;background:var(--field);border-radius:12px;padding:10px 12px;margin-bottom:2px}
.ctx .lb{color:var(--sub);font-size:13px;width:46px;flex:none}
.ctx .v{font-weight:600;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ctx .chg{color:var(--acc);font-size:14px}
.it{padding:12px 14px;border-bottom:1px solid var(--line)}
.r1{display:flex;align-items:baseline;gap:8px;font-size:18px;font-variant-numeric:tabular-nums}
.r1 .dur{margin-left:auto;font-size:15px;color:var(--sub)}
.r2{display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin:7px 0 5px;font-size:13px;color:var(--sub)}
.r3{font-size:13px;color:var(--sub)}
.late{color:var(--red)!important;font-weight:700}
.bd{display:inline-flex;align-items:center;gap:3px;border-radius:7px;padding:2px 7px;font-weight:800;font-size:14px}
.more{text-align:center;color:var(--acc);font-weight:600;padding:16px}
.msg{padding:24px 16px;text-align:center;color:var(--sub)}
.err{padding:16px;color:var(--red)}
.leg{padding:4px 16px}
.walk{color:var(--sub);font-size:14px;padding:8px 16px 8px 74px}
.st{display:flex;align-items:center;min-height:40px}
.tm{width:58px;font-variant-numeric:tabular-nums;font-size:15px;display:flex;flex-direction:column}
.tm s{font-size:11px;color:var(--sub)}
.ln{position:relative;width:26px;align-self:stretch;display:flex;align-items:center;justify-content:center}
.ln:before{content:"";position:absolute;top:0;bottom:0;left:10px;width:6px;background:var(--c)}
.st.first .ln:before{top:50%}.st.last .ln:before{bottom:50%}
.ln:after{content:"";position:relative;width:14px;height:14px;border-radius:50%;background:var(--bg);border:3px solid var(--c);box-sizing:border-box}
.st.mid .ln:after{width:8px;height:8px;border-width:2px}
.st.mid{min-height:30px;font-size:14px;color:var(--sub)}
.sn{padding-left:10px;flex:1}
.sn .pf{display:block;font-size:12px;color:var(--sub)}
.lh{padding:10px 0 4px 58px;display:flex;align-items:center;gap:8px;font-weight:600}
.tog{padding:2px 0 6px 94px;font-size:13px;color:var(--acc)}
.foot{padding:20px 16px 40px;font-size:12px;color:var(--sub);text-align:center}
.foot a{color:var(--acc)}
.acts{display:flex;gap:8px;padding:6px 14px;flex-wrap:wrap}
.acts .chip{color:var(--acc)}
`;

// Celá stránka plánovače – běží uvnitř WebView (předává se jako text funkce)
function routePage(D) {
  const app = document.getElementById("app");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const norm = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").toLowerCase();
  const EMO = { 0: "🚋", 1: "🚇", 2: "🚆", 3: "🚌", 4: "⛴️", 7: "🚡", 11: "🚎" };
  const SEMO = { metro: "🚇", train: "🚆", tram: "🚋", trolleybus: "🚎", bus: "🚌", ferry: "⛴️", funicular: "🚡" };
  const pad = n => (n < 10 ? "0" : "") + n;
  const hm = t => { const d = new Date(t); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const mins = s => Math.max(1, Math.round(s / 60));
  const fmtD = d => d < 1000 ? Math.round(d / 10) * 10 + " m" : (d / 1000).toFixed(1) + " km";
  const dist = (a, b, c, d) => { const k = Math.cos(a * Math.PI / 180), x = (d - b) * k, y = c - a; return Math.sqrt(x * x + y * y) * 111320; };

  // --- most do Scriptable ---
  let seq = 0, queue = [], waiter = null;
  const pending = {};
  window.__setWaiter = fn => { waiter = fn; flush(); };
  function flush() { if (waiter && queue.length) { const w = waiter; waiter = null; w(queue.shift()); } }
  function send(type, data) {
    return new Promise((res, rej) => { const id = ++seq; pending[id] = { res, rej }; queue.push(JSON.stringify({ id, type, data })); flush(); });
  }
  window.__resp = s => { const o = JSON.parse(s); const p = pending[o.id]; delete pending[o.id]; if (!p) return; o.error ? p.rej(new Error(o.error)) : p.res(o.data); };

  // --- stav ---
  const ST = D.state;
  const MY = D.loc ? { name: "Moje poloha", lat: D.loc[0], lon: D.loc[1], my: true } : null;
  const SLOT = { home: "🏠 Domů", work: "💼 Práce" };
  const STOPS = [];
  for (const c of Object.keys(D.stops)) for (const s of D.stops[c]) STOPS.push({ n: s[0], m: s[1], t: s[2], lat: s[3], lon: s[4], k: norm(s[0] + " " + s[1]) });
  let from = D.preset.from || MY, to = null, when = "now", whenVal = "";
  let view = "form", editing = null, results = null, nextCur = null, error = null, loading = false, sel = null;
  let addr = [], addrQ = "", timer = null;

  if (D.preset.to && ST.fav[D.preset.to]) to = ST.fav[D.preset.to];

  function store() { send("store", { fav: ST.fav, recent: ST.recent }).catch(() => {}); }

  // --- formulář + výsledky ---
  function badge(l) {
    return '<span class="bd" style="background:' + l.color + ';color:' + l.text + '">' + (EMO[l.type] || "🚌") + " " + esc(l.line) + "</span>";
  }
  function delayOf(p) { return p && p.time && p.sched ? Math.round((p.time - p.sched) / 60000) : 0; }

  function itRow(it, i) {
    const ride = it.legs.find(l => !l.walk);
    const chain = it.legs.map(l => l.walk ? (l.dur >= 60 ? "🚶" + mins(l.dur) : "") : badge(l)).filter(Boolean).join(" › ");
    let info = [];
    if (ride) {
      const dl = delayOf(ride.from);
      const inMin = Math.round((ride.from.time - Date.now()) / 60000);
      info.push((inMin <= 0 ? "odjíždí teď" : "za " + inMin + " min") + " z " + esc(ride.from.name));
      if (dl > 0) info.push('<span class="late">+' + dl + " min</span>");
      if (it.legs.some(l => l.cancelled)) info.push('<span class="late">zrušeno</span>');
    } else info.push("celá cesta pěšky");
    info.push(it.transfers ? it.transfers + (it.transfers === 1 ? " přestup" : it.transfers < 5 ? " přestupy" : " přestupů") : "bez přestupu");
    const late = ride && delayOf(ride.from) > 0;
    return '<div class="it" onclick="R.detail(' + i + ')"><div class="r1"><b class="' + (late ? "late" : "") + '">' + hm(it.start) + " → " + hm(it.end)
      + '</b><span class="dur">' + mins(it.dur) + ' min</span></div><div class="r2">' + chain + '</div><div class="r3">' + info.join(" · ") + "</div></div>";
  }

  function renderForm() {
    const f = from ? esc(from.name) : '<span class="v ph">Vyber místo</span>';
    let h = '<div class="top"><h1>➕ Trasa do cíle</h1><div class="card"><div class="fields">'
      + '<div class="fld" onclick="R.edit(\'from\')"><span class="lb">Odkud</span><span class="v' + (from ? "" : " ph") + '">' + (from ? (from.my ? "📍 " : "") + esc(from.name) : "Vyber místo") + "</span></div>"
      + '<div class="fld" onclick="R.edit(\'to\')"><span class="lb">Kam</span><span class="v' + (to ? "" : " ph") + '">' + (to ? esc(to.name) : "Kam pojedeš?") + "</span></div>"
      + '</div><div class="swap" onclick="R.swap()">⇅</div></div>'
      + '<div class="seg">' + [["now", "Teď"], ["dep", "Odjezd"], ["arr", "Příjezd"]].map(([k, t]) => '<div class="' + (when === k ? "on" : "") + '" onclick="R.when(\'' + k + '\')">' + t + "</div>").join("") + "</div>"
      + (when !== "now" ? '<input type="datetime-local" id="dt" value="' + whenVal + '" onchange="R.setDt(this.value)">' : "")
      + '<div class="btn' + (from && to && !loading ? "" : " off") + '" onclick="R.search()">' + (loading ? "Hledám…" : "Hledat spojení") + "</div></div>";
    const chips = Object.keys(SLOT).map(k => '<div class="chip" onclick="R.slot(\'' + k + '\')">' + SLOT[k] + (ST.fav[k] ? "" : " +") + "</div>").join("");
    h += '<div class="chips">' + chips + "</div>";
    if (error) h += '<div class="err">⚠️ ' + esc(error) + "</div>";
    if (results) {
      if (!results.length) h += '<div class="msg">Žádné spojení nenalezeno.</div>';
      else h += '<div class="sec">Spojení</div>' + results.map(itRow).join("") + (nextCur ? '<div class="more" onclick="R.more()">' + (loading ? "Načítám…" : "Další spojení ↓") + "</div>" : "");
    } else if (!loading && ST.recent.length) {
      h += '<div class="sec">Naposledy</div>' + ST.recent.map((p, i) => '<div class="item" onclick="R.recent(' + i + ')"><div class="ic">🕘</div><div class="nm">' + esc(p.name) + "</div></div>").join("");
    }
    h += foot();
    app.innerHTML = h;
  }

  function foot() {
    return '<div class="foot">Spojení: <a onclick="R.open(\'https://transitous.org/sources/\')">Transitous a zdroje dat</a> · © <a onclick="R.open(\'https://www.openstreetmap.org/copyright\')">OpenStreetMap</a></div>';
  }

  // --- hledání místa ---
  function renderEdit() {
    const slot = editing === "home" || editing === "work";
    const inp = ph => '<input id="q" class="qin" placeholder="' + ph + '" autocomplete="off" autocorrect="off">';
    const fRow = (k, label, p, ph) => editing === k
      ? '<div class="fld act"><span class="lb">' + label + '</span>' + inp(p ? esc(p.name) : ph) + "</div>"
      : '<div class="fld" onclick="R.edit(\'' + k + '\')"><span class="lb">' + label + '</span><span class="v' + (p ? "" : " ph") + '">'
        + (p ? (p.my ? "📍 " : "") + esc(p.name) : ph) + "</span></div>";
    const box = slot
      ? '<h1>Nastavit ' + SLOT[editing] + '</h1><div class="card"><div class="fields">' + fRow(editing, SLOT[editing].split(" ")[1], null, "Zastávka nebo adresa…") + "</div></div>"
      : '<div class="card"><div class="fields">' + fRow("from", "Odkud", from, "Odkud jedeš?") + fRow("to", "Kam", to, "Kam pojedeš?") + "</div></div>"
        + '<div class="hint">' + (editing === "from" ? "⬆️ Vybíráš <b>start</b> (Odkud)" : "⬇️ Vybíráš <b>cíl</b> (Kam)") + "</div>";
    app.innerHTML = '<div class="top"><div class="back" onclick="R.cancel()">‹ Zpět</div>' + box + '</div><div id="list"></div>';
    const q = document.getElementById("q");
    q.addEventListener("input", onInput);
    setTimeout(() => q.focus(), 200);
    renderList();
  }

  function placeRow(kind, i, ic, name, sub, d) {
    return '<div class="item" onclick="R.choose(\'' + kind + "'," + i + ')"><div class="ic">' + ic + '</div><div><div class="nm">' + esc(name) + "</div>" + (sub ? '<div class="sb">' + esc(sub) + "</div>" : "") + "</div>" + (d != null ? '<div class="dist">' + fmtD(d) + "</div>" : "") + "</div>";
  }

  let LIST = [];
  function renderList() {
    const raw = (document.getElementById("q") || {}).value || "";
    const q = norm(raw.trim());
    const c = D.center;
    LIST = [];
    let h = "";
    const add = (ic, p, sub, d) => { LIST.push(p); return placeRow("p", LIST.length - 1, ic, p.name, sub, d); };
    if (!q) {
      if (MY && editing !== "home" && editing !== "work" && !((editing === "to" ? from : to) || {}).my) h += add("📍", MY, "aktuální poloha");
      for (const k of Object.keys(SLOT)) if (ST.fav[k] && editing !== k) h += add(SLOT[k].split(" ")[0], ST.fav[k], SLOT[k].split(" ")[1]);
      if (ST.recent.length) { h += '<div class="sec">Naposledy</div>'; for (const p of ST.recent) h += add("🕘", p); }
      const other = editing === "from" ? to : from;
      const base = D.loc || (other && !other.my ? [other.lat, other.lon] : D.center);
      {
        const near = STOPS.map(s => ({ s, d: dist(base[0], base[1], s.lat, s.lon) })).sort((a, b) => a.d - b.d).slice(0, 8).filter(x => x.d < 3000);
        if (near.length) { h += '<div class="sec">📍 Zastávky ' + (D.loc ? "v okolí" : "poblíž") + '</div>'; for (const x of near) h += add(SEMO[x.s.t] || "🚏", { name: x.s.n, lat: x.s.lat, lon: x.s.lon }, x.s.m, x.d); }
      }
    } else {
      const a = [], b = [];
      for (const s of STOPS) { const p = s.k.indexOf(q); if (p === 0) a.push(s); else if (p > 0 && /[ ,.\-]/.test(s.k[p - 1])) b.push(s); }
      const byD = (x, y) => dist(c[0], c[1], x.lat, x.lon) - dist(c[0], c[1], y.lat, y.lon);
      const r = a.sort(byD).concat(b.sort(byD)).slice(0, 12);
      if (r.length) { h += '<div class="sec">🚏 Zastávky</div>'; for (const s of r) h += add(SEMO[s.t] || "🚏", { name: s.n, lat: s.lat, lon: s.lon }, s.m, dist(c[0], c[1], s.lat, s.lon)); }
      if (raw.trim().length >= 3) {
        h += '<div class="sec">🏠 Adresy a místa' + (addrQ !== raw.trim() ? " – hledám…" : "") + "</div>";
        if (addrQ === raw.trim()) {
          if (addr.length) for (const p of addr) h += add("📌", p, p.sub, dist(c[0], c[1], p.lat, p.lon));
          else h += '<div class="item"><div class="sb">Nic nenalezeno</div></div>';
        }
      }
    }
    document.getElementById("list").innerHTML = h;
  }

  function onInput() {
    renderList(); clearTimeout(timer);
    const raw = document.getElementById("q").value.trim();
    if (raw.length >= 3) timer = setTimeout(() => searchAddr(raw), 450);
  }

  async function searchAddr(raw) {
    try {
      const url = "https://photon.komoot.io/api/?limit=7&lat=" + D.center[0] + "&lon=" + D.center[1] + "&q=" + encodeURIComponent(raw);
      const js = await (await fetch(url)).json();
      const q = document.getElementById("q");
      if (!q || q.value.trim() !== raw) return;
      const seen = new Set();
      addr = (js.features || []).map(f => {
        const p = f.properties || {};
        const street = p.street ? p.street + (p.housenumber ? " " + p.housenumber : "") : "";
        const name = p.name && p.name !== p.street ? p.name + (street ? ", " + street : "") : (street || p.name || "");
        const sub = [p.district || p.locality, p.city || p.county].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", ");
        return { name, sub, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
      }).filter(a => { const k = a.name + "|" + a.sub; if (!a.name || seen.has(k)) return false; seen.add(k); return true; });
    } catch (e) { addr = []; }
    addrQ = raw;
    renderList();
  }

  // --- detail spojení ---
  function stRow(cls, color, time, sched, name, pf) {
    const late = sched && time && Math.round((time - sched) / 60000) > 0;
    const tm = late ? '<b class="late">' + hm(time) + "</b><s>" + hm(sched) + "</s>" : hm(time || sched);
    return '<div class="st ' + cls + '" style="--c:' + color + '"><div class="tm">' + tm + '</div><div class="ln"></div><div class="sn">' + esc(name) + (pf ? '<span class="pf">nást. ' + esc(pf) + "</span>" : "") + "</div></div>";
  }

  function renderDetail() {
    const it = results[sel];
    let h = '<div class="top"><div class="back" onclick="R.backToList()">‹ Spojení</div><div class="r1"><b>' + hm(it.start) + " → " + hm(it.end) + '</b><span class="dur">' + mins(it.dur) + " min</span></div>"
      + '<div class="r3">' + esc(from.name) + " → " + esc(to.name) + "</div></div>";
    it.legs.forEach((l, li) => {
      if (l.walk) {
        if (l.dur >= 30 || l.dist > 0) h += '<div class="walk">🚶 Pěšky ' + mins(l.dur) + " min" + (l.dist ? " (" + fmtD(l.dist) + ")" : "") + (li === it.legs.length - 1 ? " do cíle" : "") + "</div>";
        else h += '<div class="walk">↔ přestup</div>';
        return;
      }
      const n = l.stops.length;
      h += '<div class="leg"><div class="lh">' + badge(l) + " <span>→ " + esc(l.head) + "</span>" + (l.cancelled ? ' <span class="late">zrušeno</span>' : "") + "</div>";
      h += stRow("first", l.color, l.from.time, l.from.sched, l.from.name, l.from.track);
      h += '<div id="mid' + li + '" style="display:none">' + l.stops.map(s => stRow("mid", l.color, s.time, null, s.name)).join("") + "</div>";
      if (n) h += '<div class="tog" onclick="R.toggle(' + li + ')">' + n + (n === 1 ? " zastávka" : n < 5 ? " zastávky" : " zastávek") + " ▸</div>";
      h += stRow("last", l.color, l.to.time, l.to.sched, l.to.name, l.to.track);
      h += '<div class="r3" style="padding:2px 0 8px 94px">' + (l.rt ? "🟢 online data" : "dle jízdního řádu") + "</div></div>";
    });
    if (!to.my) h += '<div class="sec">Uložit cíl „' + esc(to.name) + '“</div><div class="acts">' + Object.keys(SLOT).map(k => '<div class="chip" onclick="R.saveFav(\'' + k + '\')">' + SLOT[k] + "</div>").join("") + "</div>";
    h += '<div class="sec">Otevřít jinde</div><div class="acts"><div class="chip" onclick="R.maps(\'apple\')">🗺 Apple Mapy</div><div class="chip" onclick="R.maps(\'google\')">🌐 Google Mapy</div></div>';
    h += foot();
    app.innerHTML = h;
    window.scrollTo(0, 0);
  }

  // --- akce ---
  function isoOf(v) { return v ? new Date(v).toISOString() : null; }
  function localNow() { const d = new Date(Date.now() + 10 * 60000); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function lastQuery() {
    return { from: { lat: from.lat, lon: from.lon }, to: { lat: to.lat, lon: to.lon }, time: when === "now" ? null : isoOf(whenVal), arriveBy: when === "arr" };
  }
  function remember(p) {
    if (!p || p.my) return;
    const k = { name: p.name, lat: p.lat, lon: p.lon };
    ST.recent = [k].concat(ST.recent.filter(r => r.name !== k.name)).slice(0, 8);
    store();
  }

  window.R = {
    edit(k) { editing = k; view = "edit"; addr = []; addrQ = ""; renderEdit(); },
    cancel() { view = "form"; renderForm(); },
    choose(_, i) {
      const p = LIST[i];
      if (editing === "home" || editing === "work") { ST.fav[editing] = { name: p.name, lat: p.lat, lon: p.lon }; store(); to = ST.fav[editing]; }
      else if (editing === "from") from = p; else to = p;
      view = "form"; results = null; error = null;
      if (from && to) R.search(); else renderForm();
    },
    swap() { const t = from; from = to; to = t; results = null; renderForm(); if (from && to) R.search(); },
    when(k) { when = k; if (k !== "now" && !whenVal) whenVal = localNow(); renderForm(); },
    setDt(v) { whenVal = v; },
    slot(k) { if (ST.fav[k]) { to = ST.fav[k]; if (from) R.search(); else renderForm(); } else R.edit(k); },
    recent(i) { to = ST.recent[i]; if (from) R.search(); else renderForm(); },
    async search() {
      if (!from || !to || loading) return;
      if (dist(from.lat, from.lon, to.lat, to.lon) < 150) { results = null; error = "Start a cíl jsou skoro na stejném místě."; renderForm(); return; }
      loading = true; error = null; results = null; nextCur = null; renderForm();
      try { const r = await send("plan", lastQuery()); results = r.its; nextCur = r.next; remember(to); }
      catch (e) { error = e.message; }
      loading = false; renderForm();
    },
    async more() {
      if (!nextCur || loading) return;
      loading = true; renderForm();
      try { const q = lastQuery(); q.cursor = nextCur; const r = await send("plan", q); results = results.concat(r.its); nextCur = r.next; }
      catch (e) { error = e.message; }
      loading = false; renderForm();
    },
    detail(i) { sel = i; view = "detail"; renderDetail(); },
    backToList() { view = "form"; renderForm(); },
    toggle(li) { const el = document.getElementById("mid" + li); el.style.display = el.style.display === "none" ? "block" : "none"; },
    saveFav(k) { ST.fav[k] = { name: to.name, lat: to.lat, lon: to.lon }; store(); const b = event && event.target; if (b) b.textContent = "✅ " + SLOT[k]; },
    maps(kind) {
      const a = from.lat + "," + from.lon, b = to.lat + "," + to.lon;
      send("open", { url: kind === "apple" ? "https://maps.apple.com/?saddr=" + a + "&daddr=" + b + "&dirflg=r"
        : "https://www.google.com/maps/dir/?api=1&origin=" + a + "&destination=" + b + "&travelmode=transit" });
    },
    open(url) { send("open", { url }); }
  };

  renderForm();
  if (from && to) R.search();
  else if (!to) setTimeout(() => R.edit("to"), 50);
}

// ---------- WIDGET „Cesta do cíle“ (parametr T:Domů / T:Práce) ----------
function routeSlot(name) {
  const n = String(name || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (!n || /^(dom|home)/.test(n)) return "home";
  if (/^(prac|work)/.test(n)) return "work";
  return null;
}

async function loadRouteWidget(slotName) {
  const state = loadRouteState();
  const slot = routeSlot(slotName);
  const target = slot ? state.fav[slot] : (state.recent || []).find(r => r.name.toLowerCase().startsWith(String(slotName).toLowerCase()));
  const label = slot === "work" ? "Práce" : slot === "home" ? "Domů" : (target ? target.name : slotName);
  if (!target) return { label, slot, its: [], error: "Ulož si cíl „" + label + "“ v aplikaci (➕ Přidat cíl)" };
  let loc = await getLocation();
  let from = loc ? { lat: loc.latitude, lon: loc.longitude } : (state.lastLoc ? { lat: state.lastLoc[0], lon: state.lastLoc[1] } : null);
  if (loc) { state.lastLoc = [loc.latitude, loc.longitude]; saveRouteState(state); }
  if (!from) return { label, slot, its: [], error: "Neznám tvou polohu (povol Scriptable polohu i pro widgety)" };
  const far = Math.hypot((target.lat - from.lat) * 111320, (target.lon - from.lon) * 111320 * Math.cos(from.lat * Math.PI / 180));
  if (far < 200) return { label, slot, its: [], error: "Jsi v cíli 🙂" };
  try {
    const r = await planRoute(from, target, { n: 5 });
    return { label, slot, its: r.its.filter(it => it.end > Date.now()), error: null };
  } catch (e) { return { label, slot, its: [], error: e.message }; }
}

async function buildRouteWidget(r) {
  const w = new ListWidget();
  w.backgroundColor = Color.dynamic(new Color("#FFFFFF"), new Color("#1C1C1E"));
  w.setPadding(12, 12, 12, 12);
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  const base = "scriptable:///run/" + encodeURIComponent(Script.name());
  w.url = base + "?action=route" + (r.slot ? "&to=" + r.slot : "");
  const textColor = Color.dynamic(Color.black(), Color.white());
  const small = family === "small";

  const header = w.addStack();
  header.centerAlignContent();
  header.backgroundColor = Color.dynamic(new Color("#F2F2F7"), new Color("#2C2C2E"));
  header.cornerRadius = 8;
  header.setPadding(4, 8, 4, 8);
  const ic = sym(r.slot === "work" ? "briefcase.fill" : r.slot === "home" ? "house.fill" : "mappin.circle.fill");
  if (ic) { const i = header.addImage(ic.image); i.imageSize = new Size(13, 13); i.tintColor = new Color("#007AFF"); header.addSpacer(5); }
  const t = header.addText((small ? "" : "Cesta: ") + r.label);
  t.font = Font.boldSystemFont(small ? 14 : 17); t.textColor = textColor; t.lineLimit = 1;
  header.addSpacer();
  const upd = header.addText(hhmm(new Date()));
  upd.font = Font.systemFont(12); upd.textColor = Color.gray();
  w.addSpacer(7);

  if (r.error || !r.its.length) {
    const e = w.addText(r.error ? (r.error.startsWith("Jsi") ? r.error : "⚠️ " + r.error) : "Žádné spojení nenalezeno");
    e.font = Font.systemFont(12); e.textColor = r.error && !r.error.startsWith("Jsi") ? Color.red() : textColor;
    w.addSpacer();
    return w;
  }

  const max = { small: 2, medium: 2, large: 5, extraLarge: 5 }[family] || 3;
  for (const it of r.its.slice(0, max)) {
    const ride = firstRide(it);
    const dep = ride ? new Date(ride.from.time) : new Date(it.start);
    const late = ride && ride.from.sched ? Math.round((ride.from.time - ride.from.sched) / 60000) : 0;
    const row = w.addStack();
    row.centerAlignContent();
    const tt = row.addText(hhmm(dep));
    tt.font = Font.boldMonospacedSystemFont(small ? 15 : 17);
    tt.textColor = late > 0 ? Color.red() : textColor;
    row.addSpacer(6);
    const rides = it.legs.filter(l => !l.walk);
    for (const l of rides.slice(0, small ? 2 : 3)) { addBadge(row, { short_name: l.line, type: l.type, color: l.color }, small); row.addSpacer(3); }
    if (!rides.length) { const wk = row.addText("🚶 pěšky"); wk.font = Font.systemFont(12); wk.textColor = textColor; }
    row.addSpacer();
    const arr = row.addText("→" + hhmm(new Date(it.end)));
    arr.font = Font.boldMonospacedSystemFont(small ? 14 : 16);
    arr.textColor = textColor;
    if (!small && ride) {
      const sub = w.addStack();
      sub.centerAlignContent();
      const walk0 = it.legs[0].walk ? Math.round(it.legs[0].dur / 60) : 0;
      const s1 = sub.addText((walk0 ? "🚶" + walk0 + " min · " : "") + ride.from.name + (late > 0 ? " · +" + late + " min" : "") + " · ");
      s1.font = Font.systemFont(12); s1.textColor = Color.gray(); s1.lineLimit = 1;
      const cd = sub.addDate(dep);
      cd.applyRelativeStyle();
      cd.font = Font.systemFont(12); cd.textColor = Color.gray();
    }
    w.addSpacer(small ? 4 : 6);
  }
  w.addSpacer();
  return w;
}

// ---------- WIDGET ----------
function addBadge(parent, route, small) {
  const color = lineColor(route);
  const fg = isLight(color) ? Color.black() : Color.white();
  const b = parent.addStack();
  b.backgroundColor = new Color(color);
  b.cornerRadius = 7;
  b.setPadding(2, 5, 2, 6);
  b.centerAlignContent();
  b.size = new Size(small ? 48 : 62, small ? 21 : 23);
  const sym = typeIcon(route.type);
  if (sym) {
    const img = b.addImage(sym.image);
    img.imageSize = new Size(small ? 12 : 14, small ? 12 : 14);
    img.tintColor = fg;
    b.addSpacer(3);
  }
  const t = b.addText(String(route.short_name));
  t.font = Font.heavySystemFont(small ? 13 : 15);
  t.textColor = fg;
  t.minimumScaleFactor = 0.6;
  t.lineLimit = 1;
}

async function buildWidget(stop, deps, error) {
  const w = new ListWidget();
  w.backgroundColor = Color.dynamic(new Color("#FFFFFF"), new Color("#1C1C1E"));
  w.setPadding(12, 12, 12, 12);
  w.refreshAfterDate = new Date(Date.now() + 60 * 1000);
  const base = "scriptable:///run/" + encodeURIComponent(Script.name());
  w.url = base;

  const textColor = Color.dynamic(Color.black(), Color.white());
  const top = w.addStack();
  top.centerAlignContent();
  const header = top.addStack();
  header.centerAlignContent();
  header.url = base + "?action=pick";           // klepnutí na název = změna zastávky
  header.backgroundColor = Color.dynamic(new Color("#F2F2F7"), new Color("#2C2C2E"));
  header.cornerRadius = 8;
  header.setPadding(4, 8, 4, 8);
  let emblem = null;
  try { emblem = await emblemData(stop.city); } catch (e) {}
  if (emblem) {
    const ei = header.addImage(emblem); ei.imageSize = new Size(13, 15); header.addSpacer(5);
  } else {
    const pin = sym("mappin.circle.fill");
    if (pin) { const pi = header.addImage(pin.image); pi.imageSize = new Size(14, 14); pi.tintColor = new Color("#E53935"); header.addSpacer(5); }
  }
  const title = header.addText(stop.name);
  title.font = Font.boldSystemFont(family === "small" ? 14 : 17);
  title.textColor = textColor;
  title.lineLimit = 1;
  header.addSpacer(4);
  const pen = sym("pencil");
  if (pen && family !== "small") { const pe = header.addImage(pen.image); pe.imageSize = new Size(11, 11); pe.tintColor = Color.gray(); }
  header.addSpacer();
  const upd = header.addText((stop.city === "wroclaw" && family !== "small" ? "dle JŘ · " : "") + hhmm(new Date()));
  upd.font = Font.systemFont(12);
  upd.textColor = Color.gray();
  const compass = sym("plus.circle.fill");
  if (compass && family !== "small") {               // ➕ = přidat cíl → trasa z této zastávky
    top.addSpacer(6);
    const rb = top.addStack();
    rb.url = base + "?action=route&from=stop";
    const ri = rb.addImage(compass.image);
    ri.imageSize = new Size(26, 26);
    ri.tintColor = new Color("#007AFF");
  }
  w.addSpacer(7);

  if (error || !deps.length) {
    const t = w.addText(error ? "⚠️ " + error : "Žádné odjezdy v příští hodině");
    t.font = Font.systemFont(12);
    t.textColor = error ? Color.red() : textColor;
    w.addSpacer();
    return w;
  }

  const more = deps.length > count;
  for (const d of deps.slice(0, count)) {
    const row = w.addStack();
    row.centerAlignContent();
    row.url = base + "?action=trip&d=" + encodeURIComponent(JSON.stringify(tripInfo(d)));
    addBadge(row, d.route, family === "small");
    row.addSpacer(7);

    const head = row.addText(d.trip.headsign || "");
    head.font = Font.mediumSystemFont(family === "small" ? 13 : 16);
    head.textColor = textColor;
    head.lineLimit = 1;
    row.addSpacer();

    const delay = delayMinutes(d);
    if (delay !== null && delay > 0 && family !== "small") {
      const dl = row.addText("+" + delay + " ");
      dl.font = Font.boldSystemFont(14);
      dl.textColor = delay >= 3 ? Color.red() : Color.orange();
    }
    const when = depTime(d);
    const timeText = row.addDate(when);
    timeText.applyTimerStyle();
    timeText.font = Font.boldMonospacedSystemFont(family === "small" ? 14 : 16);
    timeText.textColor = delay !== null && delay > 0 ? Color.red() : textColor;
    timeText.rightAlignText();
    if (family !== "small") {
      row.addSpacer(4);
      const abs = row.addText(hhmm(when));
      abs.font = Font.systemFont(13);
      abs.textColor = Color.gray();
    }
    w.addSpacer(family === "small" ? 4 : 5);
  }
  if (more && family !== "small") {                // widget neumí scrollovat → zbytek v aplikaci
    w.addSpacer(1);
    const m = w.addText("další odjezdy v aplikaci ›");
    m.font = Font.mediumSystemFont(12);
    m.textColor = new Color("#007AFF");
    m.rightAlignText();
  }
  w.addSpacer();
  return w;
}

// ---------- DETAIL SPOJE (všechny zastávky) ----------
function tripInfo(d) {
  return {
    c: d.city || "praha", svc: d.svc || null,
    tid: d.trip.id, rn: String(d.route.short_name), rt: d.route.type, h: d.trip.headsign || "",
    sid: d.stop ? d.stop.id : null, dl: d.delay && d.delay.is_available ? (d.delay.seconds || 0) : null,
    ls: d.last_stop ? d.last_stop.name : null, col: lineColor(d.route)
  };
}

function stopNameMap() {
  const map = {};
  try {
    if (fm.fileExists(STOPS_FILE)) {
      for (const s of JSON.parse(fm.readString(STOPS_FILE))) for (const id of s.ids) map[id] = s.n;
    }
  } catch (e) {}
  return map;
}

async function fetchTripPraha(tripId) {
  const url = "https://api.golemio.cz/v2/gtfs/trips/" + encodeURIComponent(tripId)
    + "?includeStopTimes=true&includeStops=true";
  const req = new Request(url);
  req.headers = { "X-Access-Token": API_KEY, "Accept": "application/json" };
  req.timeoutInterval = 15;
  const json = await req.loadJSON();
  if (req.response.statusCode >= 400) throw new Error("Chyba API " + req.response.statusCode + ": " + JSON.stringify(json).slice(0, 200));

  const stopsById = {};
  for (const st of json.stops || []) stopsById[st.stop_id] = st;
  const cache = stopNameMap();
  const times = (json.stop_times || []).slice().sort((a, b) => a.stop_sequence - b.stop_sequence);
  return times.map(t => {
    const st = t.stop || stopsById[t.stop_id] || {};
    return {
      id: t.stop_id,
      name: st.stop_name || cache[t.stop_id] || cache[String(t.stop_id).replace(/P$/, "")] || t.stop_id,
      sched: gtfsTimeToDate(t.departure_time || t.arrival_time || "00:00:00"),
      platform: st.platform_code || null
    };
  });
}

function tripBucket(tid) {
  let h = 0;
  for (const ch of String(tid)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 256;
}

async function fetchTripWroclaw(info) {
  checkWroConfig();
  const data = await wroGet("/t/" + tripBucket(info.tid) + ".json");
  const rows = data && data[info.tid];
  if (!rows) throw new Error("Trasa spoje nenalezena");
  const svc = info.svc || ymd(new Date());
  return rows.map(([name, min, key]) => ({ id: key, name, sched: minToDate(svc, min), platform: null }));
}

// live polohy vozů MPK Wrocław → odhad polohy a zpoždění spoje
async function wroVehicles(line, type) {
  const req = new Request("https://mpk.wroc.pl/bus_position");
  req.method = "POST";
  req.headers = { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" };
  req.body = "busList[" + (type === 0 ? "tram" : "bus") + "][]=" + encodeURIComponent(String(line).toLowerCase());
  req.timeoutInterval = 10;
  const js = await req.loadJSON();
  return (Array.isArray(js) ? js : []).map(v => {
    let a = parseFloat(v.x), b = parseFloat(v.y);
    if (a < b) [a, b] = [b, a]; // lat (~51) > lon (~17)
    return { lat: a, lon: b };
  }).filter(v => v.lat && v.lon);
}

function wroLive(stops, myIdx, vehicles) {
  let coords = {};
  try { for (const s of JSON.parse(fm.readString(WRO_STOPS_FILE))) coords[s.key] = s; } catch (e) {}
  const now = Date.now();
  let best = null;
  for (const v of vehicles) {
    const cosLat = Math.cos(v.lat * Math.PI / 180);
    let bi = -1, bd = 1e9;
    stops.forEach((s, i) => {
      const c = coords[s.id]; if (!c) return;
      const dx = (c.lon - v.lon) * cosLat, dy = c.lat - v.lat;
      const d = Math.sqrt(dx * dx + dy * dy) * 111320;
      if (d < bd) { bd = d; bi = i; }
    });
    if (bi < 0 || bd > 400 || (myIdx >= 0 && bi > myIdx)) continue;
    const delay = Math.round((now - stops[bi].sched.getTime()) / 60000);
    if (delay < -3 || delay > 30) continue; // jiný spoj téže linky
    if (!best || Math.abs(delay) < Math.abs(best.delay)) best = { idx: bi, delay };
  }
  return best;
}

function gtfsTimeToDate(hms) {
  const [h, m, sec] = String(hms).split(":").map(Number);
  const d = new Date(); d.setHours(0, 0, 0, 0);
  // spoje po půlnoci, které začaly včera
  const nowH = new Date().getHours();
  let hours = h;
  if (h >= 24 && nowH < 12) hours = h - 24;
  return new Date(d.getTime() + ((hours * 60 + m) * 60 + (sec || 0)) * 1000);
}

async function showTrip(info, myStopName) {
  const wro = info.c === "wroclaw";
  let stops, error = null;
  try { stops = wro ? await fetchTripWroclaw(info) : await fetchTripPraha(info.tid); } catch (e) { error = e.message; stops = []; }

  let myIdx = stops.findIndex(s => s.id === info.sid);
  if (myIdx < 0) myIdx = stops.findIndex(s => s.name === myStopName);
  let vehIdx = -1;
  let delayMin = info.dl !== null ? Math.round(info.dl / 60) : null;
  let liveNote = "";
  if (wro && stops.length) {
    try {
      const live = wroLive(stops, myIdx, await wroVehicles(info.rn, info.rt));
      if (live) { vehIdx = live.idx; delayMin = Math.max(0, live.delay); liveNote = " (odhad z polohy vozu)"; }
      else liveNote = "dle jízdního řádu, vůz nenalezen";
    } catch (e) { liveNote = "dle jízdního řádu"; }
  } else if (info.ls) {
    for (let i = 0; i < stops.length; i++) if (stops[i].name === info.ls && (myIdx < 0 || i <= myIdx)) vehIdx = i;
  }

  const rows = stops.map((s, i) => {
    const sched = s.sched;
    const past = vehIdx >= 0 ? i <= vehIdx && i !== myIdx : (myIdx >= 0 && i < myIdx);
    const est = delayMin && !past ? new Date(sched.getTime() + delayMin * 60000) : sched;
    return { name: s.name, plan: hhmm(sched), est: hhmm(est), past, mine: i === myIdx, veh: i === vehIdx, pf: s.platform };
  });

  const fg = isLight(info.col) ? "#000" : "#fff";
  const EMO = { 0: "🚋", 1: "🚇", 2: "🚆", 3: "🚌", 4: "⛴️", 7: "🚡", 11: "🚎" };
  const emo = EMO[info.rt] || "🚌";
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let delayTxt;
  if (wro && vehIdx < 0) delayTxt = liveNote;
  else delayTxt = (delayMin === null ? "bez online polohy" : delayMin > 0 ? "zpoždění +" + delayMin + " min" : delayMin < 0 ? "napřed " + (-delayMin) + " min" : "jede včas") + (wro ? liveNote : "");

  const list = rows.map(r => `
    <div class="st ${r.past ? "past" : ""} ${r.mine ? "mine" : ""}">
      <div class="tm">${r.past || r.est === r.plan ? r.plan : `<b>${r.est}</b><s>${r.plan}</s>`}</div>
      <div class="dot">${r.veh ? `<span class="veh">${emo}</span>` : ""}</div>
      <div class="nm">${esc(r.name)}${r.mine ? ' <span class="tag">tvoje zastávka</span>' : ""}${r.pf ? `<span class="pf">nást. ${esc(r.pf)}</span>` : ""}</div>
    </div>`).join("");

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--sub:#8e8e93;--line:#e5e5ea;--c:${info.col}}
@media(prefers-color-scheme:dark){:root{--bg:#000;--fg:#fff;--line:#2c2c2e}}
body{margin:0;font:16px -apple-system,system-ui;background:var(--bg);color:var(--fg)}
.hd{position:sticky;top:0;background:var(--bg);padding:16px;border-bottom:1px solid var(--line);z-index:2}
.badge{display:inline-block;background:var(--c);color:${fg};font-weight:800;font-size:20px;padding:4px 12px;border-radius:10px;margin-right:8px}
.to{font-size:20px;font-weight:700;vertical-align:middle}
.info{color:var(--sub);font-size:14px;margin-top:8px}
.list{padding:8px 0 40px}
.st{display:flex;align-items:center;min-height:46px;padding:0 16px}
.tm{width:58px;font-variant-numeric:tabular-nums;font-size:15px;display:flex;flex-direction:column}
.tm s{font-size:11px;color:var(--sub)}
.dot{position:relative;width:34px;align-self:stretch;display:flex;align-items:center;justify-content:center}
.dot:before{content:"";position:absolute;top:0;bottom:0;left:15px;width:5px;background:var(--c)}
.st:first-child .dot:before{top:50%}.st:last-child .dot:before{bottom:50%}
.dot:after{content:"";position:relative;width:13px;height:13px;border-radius:50%;background:var(--bg);border:3px solid var(--c);box-sizing:border-box}
.past{color:var(--sub)}.past .dot:before{opacity:.35}.past .dot:after{opacity:.5}
.mine{background:color-mix(in srgb,var(--c) 15%,transparent)}
.mine .nm{font-weight:700}.mine .dot:after{width:18px;height:18px;background:var(--c)}
.veh{position:absolute;z-index:1;font-size:20px;background:var(--bg);border-radius:50%;line-height:1}
.nm{padding-left:8px;flex:1}
.tag{font-size:11px;font-weight:600;background:var(--c);color:${fg};padding:2px 6px;border-radius:6px;margin-left:4px}
.pf{display:block;font-size:12px;color:var(--sub);font-weight:400}
.err{padding:20px;color:#e53935}
</style></head><body>
<div class="hd"><span class="badge">${emo} ${esc(info.rn)}</span><span class="to">→ ${esc(info.h)}</span>
<div class="info">${esc(delayTxt)}${info.ls ? " · naposledy: " + esc(info.ls) : ""}</div></div>
${error ? `<div class="err">⚠️ ${esc(error)}</div>` : ""}
<div class="list">${list}</div>
<${"script"}>const m=document.querySelector(".veh")||document.querySelector(".mine");if(m)setTimeout(()=>m.scrollIntoView({block:"center"}),100);</${"script"}>
</body></html>`;

  const wv = new WebView();
  await wv.loadHTML(html);
  await wv.present(true);
}

// ---------- AKTUALIZACE SKRIPTU ----------
const UPDATE_STATE = fm.joinPath(DIR, "pid-aktualizace.json");
const verOf = txt => { const m = String(txt).match(/PID odjezdy[^\n]*\s(v\d+)\s*\n/); return m ? m[1] : null; };

async function downloadLatest() {
  // nejdřív zjistí poslední commit → stáhne přesně ten (obejde 5min cache GitHubu)
  let ref = UPDATE_BRANCH, sha = null;
  try {
    const sr = new Request("https://api.github.com/repos/" + UPDATE_REPO + "/commits/" + UPDATE_BRANCH);
    sr.headers = { "Accept": "application/vnd.github.sha" };
    sr.timeoutInterval = 10;
    const t = (await sr.loadString()).trim();
    if (sr.response.statusCode === 200 && /^[0-9a-f]{40}$/.test(t)) ref = sha = t;
  } catch (e) {}
  const req = new Request("https://raw.githubusercontent.com/" + UPDATE_REPO + "/" + ref + "/" + UPDATE_FILE + "?t=" + Date.now());
  req.timeoutInterval = 30;
  let code = await req.loadString();
  // kontrola, že soubor je celý (začátek i konec skriptu)
  if (req.response.statusCode !== 200 || !verOf(code) || !code.trim().endsWith("Script.complete();"))
    throw new Error("stažení selhalo (" + req.response.statusCode + ")");
  code = code.replace('const API_KEY = "SEM_VLOZ_KLIC";', 'const API_KEY = "' + API_KEY + '";');
  return { code, sha };
}

function scriptPath() {
  const file = Script.name() + ".js";
  let f = FileManager.iCloud(), path = f.joinPath(f.documentsDirectory(), file);
  if (!f.fileExists(path)) { f = FileManager.local(); path = f.joinPath(f.documentsDirectory(), file); }
  return { f, path };
}

function loadUpdateState() {
  try { if (fm.fileExists(UPDATE_STATE)) return JSON.parse(fm.readString(UPDATE_STATE)); } catch (e) {}
  return {};
}

// zapíše novou verzi; vrací [stará, nová] nebo null, když je to stejný kód
function installCode(code) {
  const { f, path } = scriptPath();
  const old = f.fileExists(path) ? f.readString(path) : "";
  if (old === code) return null;
  f.writeString(path, code);
  return [verOf(old), verOf(code)];
}

async function updateScript() {
  const a = new Alert();
  try {
    const { code, sha } = await downloadLatest();
    const r = installCode(code);
    const st = loadUpdateState(); st.last = Date.now(); if (sha) st.sha = sha;
    fm.writeString(UPDATE_STATE, JSON.stringify(st));
    if (!r) { a.title = "👍 Máš nejnovější verzi"; a.message = verOf(code) || ""; }
    else {
      a.title = "✅ Aktualizováno";
      a.message = (r[0] ? r[0] + " → " : "") + (r[1] || "nová verze") + ". Zavři skript a spusť ho znovu.";
    }
  } catch (e) {
    a.title = "⚠️ Aktualizace se nepovedla";
    a.message = e.message;
  }
  a.addAction("OK");
  await a.present();
}

// automatická kontrola jednou za AUTO_UPDATE_DAYS dní (při běhu widgetu i aplikace)
async function autoUpdate() {
  if (!AUTO_UPDATE_DAYS) return;
  const st = loadUpdateState();
  if (st.last && Date.now() - st.last < AUTO_UPDATE_DAYS * 24 * 3600 * 1000) return;
  st.last = Date.now();
  fm.writeString(UPDATE_STATE, JSON.stringify(st)); // i při chybě zkusí znovu až za týden
  try {
    const { code, sha } = await downloadLatest();
    if (sha) { st.sha = sha; fm.writeString(UPDATE_STATE, JSON.stringify(st)); }
    const r = installCode(code);
    if (r && r[0] !== r[1]) {
      const n = new Notification();
      n.title = "PID odjezdy aktualizováno";
      n.body = (r[0] ? r[0] + " → " : "") + (r[1] || "nová verze") + ". Projeví se při dalším spuštění.";
      n.schedule();
    }
  } catch (e) {}
}

// ---------- TABULKA V APLIKACI ----------
async function showTable(stop, deps, error) {
  let next = null;
  const table = new UITable();
  table.showSeparators = true;

  const h = new UITableRow();
  h.isHeader = true;
  h.height = 60;
  const C = CITIES[stop.city] || CITIES.praha;
  h.addText(C.flag + " " + stop.name, C.name + " · aktualizováno " + hhmm(new Date())
    + (stop.city === "wroclaw" ? " · časy dle jízdního řádu" : "") + " · klepni na spoj pro trasu");
  table.addRow(h);

  const route = new UITableRow();
  route.dismissOnSelect = true;
  route.onSelect = () => { next = { action: "route", fromStop: true }; };
  const rt = route.addText("➕ Přidat cíl", "trasa z " + stop.name + " kamkoli");
  rt.titleColor = Color.blue();
  table.addRow(route);

  const change = new UITableRow();
  change.dismissOnSelect = true;
  change.onSelect = () => { next = { action: "pick" }; };
  const c = change.addText("🔍 Změnit zastávku / město");
  c.titleColor = Color.blue();
  table.addRow(change);

  if (error) { const r = new UITableRow(); r.addText("⚠️ " + error); table.addRow(r); }
  const tableEnd = () => {
    const up = new UITableRow();
    up.dismissOnSelect = true;
    up.onSelect = () => { next = { action: "update" }; };
    const u = up.addText("🔄 Aktualizovat skript", "stáhne nejnovější verzi, API klíč zůstane");
    u.titleColor = Color.gray();
    table.addRow(up);
  };
  const EMO = { 0: "🚋", 1: "🚇", 2: "🚆", 3: "🚌", 4: "⛴️", 7: "🚡", 11: "🚎" };
  const now = Date.now();
  for (const d of deps) {
    const r = new UITableRow();
    r.height = 52;
    r.dismissOnSelect = true;
    r.onSelect = () => { next = { action: "trip", info: tripInfo(d) }; };
    const line = r.addText((EMO[d.route.type] || "🚌") + " " + d.route.short_name);
    line.widthWeight = 22;
    line.titleColor = new Color(lineColor(d.route));
    line.titleFont = Font.heavySystemFont(16);
    const head = r.addText(d.trip.headsign || "", d.stop && d.stop.platform_code ? "Nástupiště " + d.stop.platform_code : null);
    head.widthWeight = 50;
    const mins = Math.max(0, Math.round((depTime(d) - now) / 60000));
    const delay = delayMinutes(d);
    const t = r.addText(mins + " min", hhmm(depTime(d)) + (delay > 0 ? " (+" + delay + ")" : ""));
    t.widthWeight = 28;
    t.rightAligned();
    if (delay > 0) t.titleColor = Color.red();
    table.addRow(r);
  }
  tableEnd();
  await table.present();
  return next;
}

// ---------- START ----------
async function load(stop) {
  try {
    if (stop.city !== "wroclaw" && API_KEY.startsWith("SEM_")) throw new Error("Doplň API klíč na začátku skriptu");
    return { deps: await fetchDepartures(stop), error: null };
  } catch (e) { return { deps: [], error: e.message }; }
}

await Promise.race([autoUpdate(), new Promise(r => Timer.schedule(15000, false, r))]);

if (config.runsInWidget && ROUTE_PARAM) {
  Script.setWidget(await buildRouteWidget(await loadRouteWidget(ROUTE_PARAM[2])));
} else if (config.runsInWidget) {
  const stop = currentStop();
  const { deps, error } = await load(stop);
  Script.setWidget(await buildWidget(stop, deps, error));
} else {
  count = 30;                                       // v aplikaci se dá scrollovat → víc odjezdů
  const q = args.queryParameters || {};
  let next = null;
  if (q.action === "pick") next = { action: "pick" };
  if (q.action === "route") next = { action: "route", to: q.to || null, fromStop: q.from === "stop" };
  if (q.action === "trip" && q.d) {
    try { next = { action: "trip", info: JSON.parse(q.d) }; } catch (e) {
      try { next = { action: "trip", info: JSON.parse(decodeURIComponent(q.d)) }; } catch (e2) {}
    }
  }
  while (true) {
    if (next && next.action === "pick") await pickStop();
    if (next && next.action === "trip") await showTrip(next.info, currentStop().name);
    if (next && next.action === "update") { await updateScript(); break; }
    if (next && next.action === "route") await showRoute({ to: next.to || null, fromStop: !!next.fromStop });
    const stop = currentStop();
    const { deps, error } = await load(stop);
    next = await showTable(stop, deps, error);
    if (!next) break;
  }
}
Script.complete();
