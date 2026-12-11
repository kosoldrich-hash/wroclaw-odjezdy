// PID odjezdy – widget pro Scriptable (iOS)  v6
// Data: Praha = Golemio API (live) + seznam zastávek z data.pid.cz
//       Wrocław = jízdní řád MPK (GTFS převedený GitHub Action) + live polohy vozů z mpk.wroc.pl
//
// • Klepnutí na název zastávky ve widgetu → vyhledávání zastávky s našeptávačem (nahoře výběr Praha/Wrocław)
// • Klepnutí jinam → tabulka odjezdů (a tlačítko „Změnit zastávku“)
// • Parametr widgetu (nepovinný):  Název;počet;linky   např.  Anděl;6;9,12,20
//   – Wrocław: před název dej „W:“, např.  W:Rynek;6
//   – prázdný název (např. „;6“) = použije zastávku vybranou ve vyhledávání

// ===== NASTAVENÍ =====
const API_KEY = "SEM_VLOZ_KLIC";
const DEFAULT_STOP = "Anděl";
const MINUTES_AHEAD = 60;
const WROCLAW_DATA = "https://kosoldrich-hash.github.io/wroclaw-odjezdy"; // adresa GitHub Pages s daty pro Wrocław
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
const defaultCount = { small: 4, medium: 5, large: 11, extraLarge: 11 }[family] || 10;
const count = parseInt(param[1]) || defaultCount;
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

function currentStop() {
  if (param[0]) {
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
  return deps.slice(0, count);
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

// ---------- WIDGET ----------
function addBadge(parent, route, small) {
  const color = lineColor(route);
  const fg = isLight(color) ? Color.black() : Color.white();
  const b = parent.addStack();
  b.backgroundColor = new Color(color);
  b.cornerRadius = 7;
  b.setPadding(2, 5, 2, 6);
  b.centerAlignContent();
  b.size = new Size(small ? 44 : 52, 19);
  const sym = typeIcon(route.type);
  if (sym) {
    const img = b.addImage(sym.image);
    img.imageSize = new Size(11, 11);
    img.tintColor = fg;
    b.addSpacer(3);
  }
  const t = b.addText(String(route.short_name));
  t.font = Font.heavySystemFont(12);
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
  const header = w.addStack();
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
  title.font = Font.boldSystemFont(family === "small" ? 12 : 14);
  title.textColor = textColor;
  title.lineLimit = 1;
  header.addSpacer(4);
  const pen = sym("pencil");
  if (pen && family !== "small") { const pe = header.addImage(pen.image); pe.imageSize = new Size(11, 11); pe.tintColor = Color.gray(); }
  header.addSpacer();
  const upd = header.addText((stop.city === "wroclaw" && family !== "small" ? "dle JŘ · " : "") + hhmm(new Date()));
  upd.font = Font.systemFont(10);
  upd.textColor = Color.gray();
  w.addSpacer(7);

  if (error || !deps.length) {
    const t = w.addText(error ? "⚠️ " + error : "Žádné odjezdy v příští hodině");
    t.font = Font.systemFont(12);
    t.textColor = error ? Color.red() : textColor;
    w.addSpacer();
    return w;
  }

  for (const d of deps) {
    const row = w.addStack();
    row.centerAlignContent();
    row.url = base + "?action=trip&d=" + encodeURIComponent(JSON.stringify(tripInfo(d)));
    addBadge(row, d.route, family === "small");
    row.addSpacer(7);

    const head = row.addText(d.trip.headsign || "");
    head.font = Font.mediumSystemFont(12);
    head.textColor = textColor;
    head.lineLimit = 1;
    row.addSpacer();

    const delay = delayMinutes(d);
    if (delay !== null && delay > 0 && family !== "small") {
      const dl = row.addText("+" + delay + " ");
      dl.font = Font.boldSystemFont(11);
      dl.textColor = delay >= 3 ? Color.red() : Color.orange();
    }
    const when = depTime(d);
    const timeText = row.addDate(when);
    timeText.applyTimerStyle();
    timeText.font = Font.boldMonospacedSystemFont(12);
    timeText.textColor = delay !== null && delay > 0 ? Color.red() : textColor;
    timeText.rightAlignText();
    if (family !== "small") {
      row.addSpacer(4);
      const abs = row.addText(hhmm(when));
      abs.font = Font.systemFont(10);
      abs.textColor = Color.gray();
    }
    w.addSpacer(family === "small" ? 3 : 5);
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

  const change = new UITableRow();
  change.dismissOnSelect = true;
  change.onSelect = () => { next = { action: "pick" }; };
  const c = change.addText("🔍 Změnit zastávku / město");
  c.titleColor = Color.blue();
  table.addRow(change);

  if (error) { const r = new UITableRow(); r.addText("⚠️ " + error); table.addRow(r); }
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

if (config.runsInWidget) {
  const stop = currentStop();
  const { deps, error } = await load(stop);
  Script.setWidget(await buildWidget(stop, deps, error));
} else {
  const q = args.queryParameters || {};
  let next = null;
  if (q.action === "pick") next = { action: "pick" };
  if (q.action === "trip" && q.d) {
    try { next = { action: "trip", info: JSON.parse(q.d) }; } catch (e) {
      try { next = { action: "trip", info: JSON.parse(decodeURIComponent(q.d)) }; } catch (e2) {}
    }
  }
  while (true) {
    if (next && next.action === "pick") await pickStop();
    if (next && next.action === "trip") await showTrip(next.info, currentStop().name);
    const stop = currentStop();
    const { deps, error } = await load(stop);
    next = await showTable(stop, deps, error);
    if (!next) break;
  }
}
Script.complete();
