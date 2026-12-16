import L from 'leaflet'
import { haversine } from './geo.js'
import { loadBlock, blockIndex, BLOCK, CELLS_PER_DEGREE } from './depthGrid.js'
import { SHOM_SOURCE, HD_BASE } from './hdIsobathLayer.js'
import { LIGURIA_ISOBATH_SOURCE } from './liguriaIsobaths.js'
import { BALEARI_ISOBATH_SOURCE } from './baleariIsobaths.js'
import { loadTile as loadWaterTile } from './waterMask.js'
import { shomTileUrl, SHOM_OFFLINE_ZOOMS } from './shomRelief.js'
import { storeAdopt, storeClearArea, storePut } from './tileStore.js'
import { chartDownloadJobs, chartTileCount } from './chartCache.js'

/*
 * Carta per l'offline lungo una rotta (una fascia attorno ai tratti) o in
 * una zona disegnata col poligono (o col rettangolo, le zone di prima), con
 * segnalamenti (OpenSeaMap), batimetria e isobate EMODnet, rilievo Shom
 * (se acceso), griglie di profondità, costa OSM (che offline disegna anche la terra), isobate di
 * dettaglio Shom e Regione Liguria, aree protette e ordinanze.
 *
 * Le carte raster si salvano qui nell'archivio IndexedDB (tileStore.js, area
 * 'offline', mai sfoltita); i dati passano dai loro caricatori e il service
 * worker li salva nello stesso archivio (area 'geo'). La carta di base Esri non si scarica in blocco
 * (le condizioni d'uso non lo permettono): offline la sostituisce la terra
 * dalla costa OSM, e restano le zone già viste navigando.
 * Con la Carta TIMONE come sfondo si scarica anche lei (chartCache.js): i
 * suoi fondali, la base nautica Open Waters, simboli e caratteri.
 */

const OFFLINE_CACHE = 'timone-offline'
const META_KEY = 'timone.offline'
const BUFFER_M = 1852 // un miglio per lato
const NEAR_M = 926 // al massimo dettaglio dei segnalamenti, mezzo miglio
// Lavori in parallelo: con la carta ferma (durante i gesti lo scaricamento
// aspetta, holdDownloads) 8 richieste piccole alla volta non pesano sull'iPad
const PARALLEL = 8
// Allo zoom più alto (Carta TIMONE z14, costa z14) basta mezzo miglio per
// lato: lì si guarda la barca da vicino. Gli altri zoom restano a un miglio
const CHART_TOP_Z = 15 // zoom Leaflet dei tasselli z14 da 512 px di MapLibre
const HOLD_MS = 2500
const rad = Math.PI / 180

/*
 * Livelli di scaricamento. Dettaglio: tutti gli zoom (rotte e zone piccole).
 * Base: zone grandi fino a zoom 14, senza isobate di dettaglio e con la
 * costa meno fine; per gli zoom spinti si scarica poi il dettaglio dove serve.
 */
export const LEVELS = {
  detail: { prefix: 'area:', seamarks: [10, 16], bathy: [8, 13], water: [8, 14], hd: true, chart: 15, maxTiles: 12000 },
  wide: { prefix: 'wide:', seamarks: [10, 14], bathy: [8, 12], water: [8, 11], hd: false, chart: 13, maxTiles: 15000 },
}

// Tasselli raster dalla mappa (URL e parametri come quando si naviga)
let mapLayers = {}
export function setOfflineLayers(layers) {
  mapLayers = { ...mapLayers, ...layers }
}

const tileX = (lon, n) => Math.floor(((lon + 180) / 360) * n)
const tileY = (lat, n) => {
  const r = lat * rad
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
}

// Punti lungo i tratti ogni `stepM` metri
function samples(points, stepM) {
  const out = []
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]
    const b = points[k]
    const steps = Math.max(1, Math.ceil(haversine(a.lat, a.lon, b.lat, b.lon) / stepM))
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t })
    }
  }
  return out
}

const around = (p, m) => {
  const dLat = m / 111320
  const dLon = m / (111320 * Math.cos(p.lat * rad))
  return L.latLngBounds([p.lat - dLat, p.lon - dLon], [p.lat + dLat, p.lon + dLon])
}

/** Tasselli {x, y, z} entro `bufM` dai tratti, a zoom z (tasselli da tileSize px) */
export function corridorTiles(points, z, bufM, tileSize = 256) {
  const n = (2 ** z * 256) / tileSize
  const tileM = (40075016 * Math.cos(points[0].lat * rad)) / n
  const out = new Map()
  for (const p of samples(points, Math.max(50, Math.min(bufM, tileM / 2)))) {
    const b = around(p, bufM)
    for (let x = tileX(b.getWest(), n); x <= tileX(b.getEast(), n); x++) {
      for (let y = tileY(b.getNorth(), n); y <= tileY(b.getSouth(), n); y++) out.set(`${x}/${y}`, { x, y, z })
    }
  }
  return [...out.values()]
}

/** Tasselli {x, y, z} che coprono un rettangolo */
function boundsTiles(b, z, tileSize = 256) {
  const n = (2 ** z * 256) / tileSize
  const out = []
  for (let x = tileX(b.getWest(), n); x <= tileX(b.getEast(), n); x++) {
    for (let y = tileY(b.getNorth(), n); y <= tileY(b.getSouth(), n); y++) out.push({ x, y, z })
  }
  return out
}

// Un rettangolo in pezzi da `step` gradi (le fonti a blocchi ne vogliono di piccoli)
function splitBounds(b, step) {
  const out = []
  for (let lat = b.getSouth(); lat < b.getNorth(); lat += step) {
    for (let lon = b.getWest(); lon < b.getEast(); lon += step) {
      out.push(L.latLngBounds([lat, lon], [Math.min(lat + step, b.getNorth()), Math.min(lon + step, b.getEast())]))
    }
  }
  return out
}

// ---------------------------------------------------------------- poligoni
// Zona disegnata a punti: [{ lat, lon }], almeno 3, chiusa da sola.
// I lati si trattano come rette in lat/lon: su pochi km la differenza con
// la Mercatore della carta è sotto il metro.

const tileLat = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / rad

/** Intervalli di longitudine [w, e] occupati dal poligono nella fascia di latitudini [south, north] */
function stripRanges(poly, south, north) {
  const out = []
  // i lati dentro la fascia
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const lo = Math.max(Math.min(a.lat, b.lat), south)
    const hi = Math.min(Math.max(a.lat, b.lat), north)
    if (lo > hi) continue
    if (a.lat === b.lat) {
      out.push([Math.min(a.lon, b.lon), Math.max(a.lon, b.lon)])
      continue
    }
    const at = (lat) => a.lon + ((lat - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon)
    const l1 = at(lo)
    const l2 = at(hi)
    out.push([Math.min(l1, l2), Math.max(l1, l2)])
  }
  // e l'interno, a metà fascia: dove nessun lato passa, la fascia è tutta dentro o tutta fuori
  const mid = (south + north) / 2
  const xs = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    if (a.lat > mid !== b.lat > mid) xs.push(a.lon + ((mid - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon))
  }
  xs.sort((p, q) => p - q)
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]])
  return out
}

const polyBounds = (poly) =>
  L.latLngBounds(
    [Math.min(...poly.map((p) => p.lat)), Math.min(...poly.map((p) => p.lon))],
    [Math.max(...poly.map((p) => p.lat)), Math.max(...poly.map((p) => p.lon))]
  )

/** Tasselli {x, y, z} che toccano il poligono */
export function polygonTiles(poly, z, tileSize = 256) {
  const n = (2 ** z * 256) / tileSize
  const b = polyBounds(poly)
  const out = []
  for (let y = tileY(b.getNorth(), n); y <= tileY(b.getSouth(), n); y++) {
    const xs = new Set()
    for (const [w, e] of stripRanges(poly, tileLat(y + 1, n), tileLat(y, n))) {
      for (let x = tileX(w, n); x <= tileX(e, n); x++) xs.add(x)
    }
    for (const x of xs) out.push({ x, y, z })
  }
  return out
}

/** Il riquadro tocca il poligono? */
function boundsHitPolygon(b, poly) {
  return stripRanges(poly, b.getSouth(), b.getNorth()).some(([w, e]) => w <= b.getEast() && e >= b.getWest())
}

/** Superficie del poligono in metri quadri (piano locale) */
export function polygonAreaM2(poly) {
  const lat0 = poly.reduce((s, p) => s + p.lat, 0) / poly.length
  const mLon = 111320 * Math.cos(lat0 * rad)
  let a = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    a += p.lon * mLon * q.lat * 111320 - q.lon * mLon * p.lat * 111320
  }
  return Math.abs(a) / 2
}

const polyKey = (poly) => poly.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(';')

const routeKey = (points) => points.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';')

// ------------------------------------------------ dettaglio solo sotto costa
// In alto mare il dettaglio (zoom 13+, rilievo Shom, isobate fini) non serve:
// niente boe né fari, fondale profondo. Lungo la rotta si tiene solo dove
// entro DETAIL_NEAR_M c'è terra o un fondale meno profondo di DETAIL_DEPTH_M.
// Su Genova–Capo Corso i segnali a zoom 15–16 e la costa a zoom 13–14 erano
// quasi metà del download, tutti in mare aperto
const DETAIL_ZOOM = 13
const DETAIL_DEPTH_M = 100
const DETAIL_NEAR_M = BUFFER_M
const DETAIL_STEP_M = 500
const CELL_STEP = 2 // si guarda una cella su due (~230 m)

/**
 * Tratti della rotta che vogliono il dettaglio: array di polilinee {lat, lon}.
 * Senza profondità (blocco non scaricabile) il tratto lo vuole, per prudenza.
 */
async function detailRuns(points) {
  const pts = samples(points, DETAIL_STEP_M)
  const keys = new Map()
  for (const p of pts) {
    const b = around(p, DETAIL_NEAR_M)
    for (let bx = blockIndex(b.getWest()); bx <= blockIndex(b.getEast()); bx++) {
      for (let by = blockIndex(b.getSouth()); by <= blockIndex(b.getNorth()); by++) keys.set(`${bx},${by}`, [bx, by])
    }
  }
  const blocks = new Map()
  await Promise.all(
    [...keys.entries()].map(([key, [bx, by]]) =>
      loadBlock(bx, by)
        .then((b) => blocks.set(key, b))
        .catch(() => blocks.set(key, null))
    )
  )
  // Quota della cella (I, J): mare negativo; undefined se manca il dato
  const cell = (I, J) => {
    const b = blocks.get(`${Math.floor(I / BLOCK)},${Math.floor(J / BLOCK)}`)
    if (!b) return undefined
    const c = I - b.i0
    const r = b.jTop - J
    if (c < 0 || r < 0 || c >= b.width || r >= b.height) return undefined
    return b.values[r * b.width + c]
  }
  const near = (p) => {
    const rLat = Math.ceil((DETAIL_NEAR_M / 111320) * CELLS_PER_DEGREE)
    const rLon = Math.ceil((DETAIL_NEAR_M / (111320 * Math.cos(p.lat * rad))) * CELLS_PER_DEGREE)
    const I0 = Math.floor(p.lon * CELLS_PER_DEGREE)
    const J0 = Math.floor(p.lat * CELLS_PER_DEGREE)
    for (let dj = -rLat; dj <= rLat; dj += CELL_STEP) {
      for (let di = -rLon; di <= rLon; di += CELL_STEP) {
        if ((di / rLon) ** 2 + (dj / rLat) ** 2 > 1) continue
        const v = cell(I0 + di, J0 + dj)
        if (v === undefined || v > -DETAIL_DEPTH_M) return true
      }
    }
    return false
  }
  const runs = []
  let run = null
  for (const p of pts) {
    if (near(p)) {
      if (!run) runs.push((run = []))
      run.push(p)
    } else run = null
  }
  // Un tratto di un punto solo: corridorTiles vuole almeno due punti
  return runs.map((r) => (r.length > 1 ? r : [r[0], r[0]]))
}

/*
 * Piano di scaricamento: tiles(z, bufM, tileSize) → tasselli (dal dettaglio
 * in su solo nei tratti sotto costa); views → riquadri piccoli per le fonti a
 * blocchi (griglie); nearViews → per le isobate di dettaglio.
 * runs: tratti che vogliono il dettaglio (detailRuns), null = tutta la rotta.
 */
function routePlan(points, runs = null) {
  const near = runs ?? [points]
  const nearTiles = (z, bufM, tileSize) => {
    const out = new Map()
    for (const r of near) for (const t of corridorTiles(r, z, bufM, tileSize)) out.set(`${t.x}/${t.y}`, t)
    return [...out.values()]
  }
  return {
    key: routeKey(points),
    kind: 'route',
    level: LEVELS.detail,
    tiles: (z, bufM, tileSize) => (z >= DETAIL_ZOOM ? nearTiles(z, bufM, tileSize) : corridorTiles(points, z, bufM, tileSize)),
    nearTiles,
    views: samples(points, 1000).map((p) => around(p, BUFFER_M)),
    nearViews: near.flatMap((r) => samples(r, 1000).map((p) => around(p, BUFFER_M))),
  }
}

function areaPlan(shape, level = LEVELS.detail) {
  if (Array.isArray(shape)) {
    return {
      key: `${level.prefix}${polyKey(shape)}`,
      kind: 'area',
      level,
      tiles: (z, bufM, tileSize) => polygonTiles(shape, z, tileSize),
      views: splitBounds(polyBounds(shape), 0.05).filter((v) => boundsHitPolygon(v, shape)),
    }
  }
  const bounds = shape
  return {
    key: `${level.prefix}${bounds.toBBoxString()}`,
    kind: 'area',
    level,
    tiles: (z, bufM, tileSize) => boundsTiles(bounds, z, tileSize),
    views: splitBounds(bounds, 0.05),
  }
}

function readMeta() {
  try {
    return JSON.parse(localStorage.getItem(META_KEY)) || {}
  } catch {
    return {}
  }
}

export const OFFLINE_EVENT = 'timone-offline' // sulla window, a ogni nuovo scaricamento

/**
 * Zone già scaricate, per mostrarle sulla carta: { kind: 'route', points,
 * bufferM } (fascia attorno ai tratti), { kind: 'polygon', points } o
 * { kind: 'area', bounds } (i rettangoli di prima), con level 'detail' o 'wide'
 */
export function offlineZones() {
  const zones = []
  const parse = (s) =>
    s.split(';').map((p) => {
      const [lat, lon] = p.split(',').map(Number)
      return { lat, lon }
    })
  const valid = (pts) => pts.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
  for (const key of Object.keys(readMeta())) {
    const wide = key.startsWith(LEVELS.wide.prefix)
    if ((wide || key.startsWith(LEVELS.detail.prefix)) && key.includes(';')) {
      const points = parse(key.slice(5))
      if (points.length >= 3 && valid(points)) zones.push({ kind: 'polygon', level: wide ? 'wide' : 'detail', points })
    } else if (wide || key.startsWith(LEVELS.detail.prefix)) {
      const [w, so, e, n] = key.slice(5).split(',').map(Number)
      if ([w, so, e, n].every(Number.isFinite)) {
        zones.push({ kind: 'area', level: wide ? 'wide' : 'detail', bounds: L.latLngBounds([so, w], [n, e]) })
      }
    } else {
      const points = parse(key)
      if (points.length >= 2 && valid(points)) {
        zones.push({ kind: 'route', level: 'detail', points, bufferM: BUFFER_M })
      }
    }
  }
  return zones
}

/*
 * La rotta è già tutta dentro zone scaricate in dettaglio (zone, poligoni o
 * fasce di altre rotte)? Ogni punto della rotta, ogni 300 m, e i punti di
 * fianco nelle quattro direzioni devono stare in una di esse.
 * La sola base generale non basta: non ha gli zoom di dettaglio.
 * Di fianco si guarda un po' meno del mezzo miglio scaricato: con la misura
 * esatta bastava spostare la rotta di pochi metri per riscaricarla tutta,
 * quando i tasselli (quasi 2 km di lato) coprono già anche lo spostamento.
 */
const COVER_STEP_M = 300
const COVER_SIDE_M = NEAR_M - 350
function inPolygonLL(pts, lat, lon) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]
    const b = pts[j]
    if (a.lat > lat !== b.lat > lat && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside
  }
  return inside
}
function nearRoute(route, lat, lon, maxM) {
  const k = 111320
  const cos = Math.cos((lat * Math.PI) / 180)
  for (let i = 1; i < route.length; i++) {
    const ax = (route[i - 1].lon - lon) * k * cos
    const ay = (route[i - 1].lat - lat) * k
    const bx = (route[i].lon - lon) * k * cos
    const by = (route[i].lat - lat) * k
    const vx = bx - ax
    const vy = by - ay
    const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / (vx * vx + vy * vy || 1)))
    if (Math.hypot(ax + t * vx, ay + t * vy) <= maxM) return true
  }
  return false
}
export function routeCovered(points) {
  if (points.length < 2) return false
  const zones = offlineZones().filter((z) => z.level !== 'wide')
  if (!zones.length) return false
  const inAny = (lat, lon) =>
    zones.some((z) =>
      z.kind === 'area'
        ? z.bounds.contains([lat, lon])
        : z.kind === 'polygon'
          ? inPolygonLL(z.points, lat, lon)
          : nearRoute(z.points, lat, lon, z.bufferM - NEAR_M)
    )
  const dLat = COVER_SIDE_M / 111320
  for (const p of samples(points, COVER_STEP_M)) {
    const dLon = COVER_SIDE_M / (111320 * Math.cos((p.lat * Math.PI) / 180))
    for (const [la, lo] of [[p.lat, p.lon], [p.lat + dLat, p.lon], [p.lat - dLat, p.lon], [p.lat, p.lon + dLon], [p.lat, p.lon - dLon]]) {
      if (!inAny(la, lo)) return false
    }
  }
  return true
}

/** Scaricamento già fatto per questa rotta: { at, bytes, items, failed } o null */
export function offlineInfo(points) {
  return points.length >= 2 ? readMeta()[routeKey(points)] || null : null
}

// URL dei tasselli raster del piano, per ogni strato presente sulla carta
function rasterUrls(plan) {
  const urls = []
  const { seamarks: seamarksLayer, bathy: bathyLayer, isobathsWms, shomRelief, timoneChart } = mapLayers
  // Con la Carta TIMONE come sfondo segnali e fondali sono già nella carta
  // vettoriale: le immagini OpenSeaMap ed EMODnet non si vedono, sarebbero
  // due terzi dello scaricamento per niente
  const seamarks = timoneChart ? null : seamarksLayer
  const bathy = timoneChart ? null : bathyLayer
  const template = (layer, t) => L.Util.template(layer._url, { ...layer.options, ...t, s: 'a', r: '' })
  if (seamarks) {
    const [z0, z1] = plan.level.seamarks
    for (let z = z0; z <= z1; z++) {
      for (const t of plan.tiles(z, z === 16 ? NEAR_M : BUFFER_M)) urls.push(template(seamarks, t))
    }
  }
  if (bathy) {
    const [z0, z1] = plan.level.bathy
    for (let z = z0; z <= z1; z++) for (const t of plan.tiles(z, BUFFER_M)) urls.push(template(bathy, t))
  }
  // WMS: l'URL (con il riquadro) lo calcola lo strato, se è sulla carta
  if (isobathsWms?._map) {
    for (let z = 9; z <= 11; z++) {
      for (const t of plan.tiles(z, BUFFER_M, 512)) {
        const c = L.point(t.x, t.y)
        c.z = z
        urls.push(isobathsWms.getTileUrl(c))
      }
    }
  }
  // Rilievo Shom (Corsica, Provenza), se è acceso: tasselli grandi e lenti
  // da preparare, quindi solo nel dettaglio e non oltre zoom 15 (14 per le zone)
  if (shomRelief?._map && plan.level.hd) {
    const [z0, z1] = SHOM_OFFLINE_ZOOMS[plan.kind]
    for (let z = z0; z <= z1; z++) {
      for (const t of (plan.nearTiles ?? plan.tiles)(z, BUFFER_M, 512)) {
        const url = shomTileUrl(t.z, t.x, t.y)
        if (url) urls.push(url)
      }
    }
  }
  return urls
}

// Caricamenti dei dati: costa, griglie, isobate di dettaglio, aree e ordinanze
async function dataJobs(plan) {
  const jobs = []
  const [w0, w1] = plan.level.water
  for (let z = w0; z <= w1; z++) {
    const buf = plan.kind === 'route' && z >= 14 ? NEAR_M : BUFFER_M
    for (const t of plan.tiles(z, buf)) jobs.push(() => loadWaterTile(t.z, t.x, t.y))
  }
  const blocks = new Map()
  const shom = new Set()
  const liguria = new Set()
  const baleari = new Set()
  for (const view of plan.views) {
    for (let bx = blockIndex(view.getWest()); bx <= blockIndex(view.getEast()); bx++) {
      for (let by = blockIndex(view.getSouth()); by <= blockIndex(view.getNorth()); by++) blocks.set(`${bx},${by}`, [bx, by])
    }
  }
  // Le isobate di dettaglio bastano a passi di ~3 km (non nella base larga),
  // e lungo le rotte solo nei tratti sotto costa
  const hdViews = plan.nearViews ?? plan.views
  // Isobate di dettaglio (Shom, Liguria, Baleari): con la Carta TIMONE non si disegnano
  const wantHd = plan.level.hd && !mapLayers.timoneChart
  for (let i = 0; wantHd && i < hdViews.length; i += hdViews.length > 50 ? 3 : 1) {
    const view = hdViews[i]
    for (const name of await SHOM_SOURCE.names(view)) shom.add(name)
    for (const name of await LIGURIA_ISOBATH_SOURCE.names(view)) liguria.add(name)
    for (const name of await BALEARI_ISOBATH_SOURCE.names(view)) baleari.add(name)
  }
  for (const [bx, by] of blocks.values()) jobs.push(() => loadBlock(bx, by))
  for (const name of shom) {
    jobs.push(() => SHOM_SOURCE.load(name))
    jobs.push(() => fetch(`${HD_BASE}${name}.bin`).then((r) => r.arrayBuffer()))
  }
  for (const name of liguria) jobs.push(() => LIGURIA_ISOBATH_SOURCE.load(name))
  for (const name of baleari) jobs.push(() => BALEARI_ISOBATH_SOURCE.load(name))

  const base = import.meta.env.BASE_URL
  jobs.push(() => fetch(`${base}protected-areas.json`).then((r) => r.json()))
  jobs.push(() => fetch(`${base}park-zones.json`).then((r) => r.json()))
  jobs.push(() => fetch(`${base}ordinance-zones.json`).then((r) => r.json()))
  jobs.push(() => fetch(`${base}ordinances.json`).then((r) => r.json()))
  return jobs
}

// Mentre si zooma o si trascina lo scaricamento aspetta: sull'iPad centinaia di
// richieste insieme al gesto bloccavano la carta
let holdUntil = 0
export const holdDownloads = () => {
  holdUntil = Date.now() + HOLD_MS
}
/** Per i lavori pesanti: si risolve quando la carta è ferma. */
export async function mapAtRest() {
  while (Date.now() < holdUntil) await new Promise((resolve) => setTimeout(resolve, 200))
}

// Lavori di un piano: ognuno ritorna i byte scaricati (0 se c'era già)
async function planJobs(plan, signal) {
  const urls = [...new Set(rasterUrls(plan))]
  // Carta TIMONE (se è lo sfondo): tasselli fino allo zoom del livello
  const chart = mapLayers.timoneChart
    ? await chartDownloadJobs((z, ts) => plan.tiles(z, plan.kind === 'route' && z >= CHART_TOP_Z ? NEAR_M : BUFFER_M, ts), plan.level.chart, plan.key, signal).catch(() => [])
    : []
  const jobs = [
    ...chart,
    ...urls.map((url) => async () => {
      // Già salvata (vista navigando o in un altro scaricamento): diventa di questo
      if (await storeAdopt(url, plan.key)) return 0
      const res = await fetch(url, { mode: 'cors', credentials: 'omit', signal })
      if (!res.ok) throw new Error(`${res.status}`)
      const blob = await res.blob()
      await storePut(url, blob, res.headers.get('Content-Type') || 'image/png', 'offline', plan.key)
      return blob.size
    }),
    ...(await dataJobs(plan)),
  ]
  return jobs
}

/**
 * Scarica uno o più piani in un'unica coda (il primo è quello chiesto, gli
 * altri di contorno); ogni piano ha il suo riepilogo. Ritorna quello del primo.
 */
async function downloadPlan(plans, { onProgress = () => {}, signal } = {}) {
  navigator.storage?.persist?.().catch(() => {}) // Safari: non cancellare i dati da solo
  plans = Array.isArray(plans) ? plans : [plans]
  const perPlan = []
  const jobs = []
  for (const plan of plans) {
    const own = { bytes: 0, items: 0, failed: 0 }
    perPlan.push(own)
    for (const job of await planJobs(plan, signal)) {
      own.items++
      jobs.push(async () => {
        try {
          const size = await job()
          if (typeof size === 'number') own.bytes += size
          return size
        } catch (err) {
          own.failed++
          throw err
        }
      })
    }
  }

  const state = { done: 0, total: jobs.length, bytes: 0, failed: 0 }
  onProgress({ ...state })
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      while (Date.now() < holdUntil && !signal?.aborted) await new Promise((resolve) => setTimeout(resolve, 250))
      if (signal?.aborted) return
      const job = jobs[next++]
      try {
        const size = await job()
        if (typeof size === 'number') state.bytes += size
      } catch {
        if (signal?.aborted) return
        state.failed++
      }
      state.done++
      onProgress({ ...state })
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  if (signal?.aborted) throw new DOMException('Annullato', 'AbortError')

  const at = Date.now()
  const meta = readMeta()
  plans.forEach((plan, i) => {
    meta[plan.key] = { at, ...perPlan[i] }
  })
  // il riepilogo per chi l'ha chiesto: tutto quanto scaricato
  const summary = { at, bytes: state.bytes, items: state.total, failed: state.failed }
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta))
  } catch {
    // spazio pieno: il riepilogo si perde, i dati restano
  }
  window.dispatchEvent(new Event(OFFLINE_EVENT))
  return summary
}

/**
 * Scarica la fascia attorno alla rotta. onProgress({ done, total, bytes,
 * failed }); `signal` per annullare. Ritorna il riepilogo salvato.
 */
export async function downloadCorridor(points, opts) {
  if (points.length < 2) throw new Error('Servono almeno 2 punti')
  // Senza le profondità (es. servizio EMODnet giù) si scarica tutto il dettaglio
  const runs = await detailRuns(points).catch(() => null)
  return downloadPlan(routePlan(points, runs), opts)
}

/** Quante voci scaricherebbe la rotta, con e senza il taglio del dettaglio (per le prove) */
export async function corridorCounts(points) {
  const runs = await detailRuns(points)
  const count = (plan) => new Set(rasterUrls(plan)).size
  const water = (plan) => {
    let n = 0
    for (let z = plan.level.water[0]; z <= plan.level.water[1]; z++) n += plan.tiles(z, BUFFER_M).length
    return n
  }
  const full = routePlan(points)
  const cut = routePlan(points, runs)
  const end = (p) => [Math.round(p.lat * 1000) / 1000, Math.round(p.lon * 1000) / 1000]
  return { runs: runs.map((r) => [end(r[0]), end(r[r.length - 1])]), before: { raster: count(full), water: water(full) }, after: { raster: count(cut), water: water(cut) } }
}

/**
 * Scarica la zona al livello dato ('detail' | 'wide'): un poligono
 * [{ lat, lon }] (almeno 3 punti) o un rettangolo (L.LatLngBounds)
 */
export function downloadArea(shape, opts, level = 'detail') {
  const plans = [areaPlan(shape, LEVELS[level])]
  const around = level === 'detail' ? surroundBounds(shape) : null
  if (around) plans.push(areaPlan(around, LEVELS.wide))
  return downloadPlan(plans, opts)
}

/*
 * Col dettaglio anche la base attorno: offline, allargando la vista, fuori
 * dalla zona la carta non resta vuota. Un rettangolo SURROUND_M più largo
 * per lato (la base pesa poco); se è troppo grande, meno largo.
 */
const SURROUND_M = [18520, 9260, 3704] // 10, 5, 2 miglia
function surroundBounds(shape) {
  const b = Array.isArray(shape) ? polyBounds(shape) : shape
  const lat = b.getCenter().lat
  for (const m of SURROUND_M) {
    const dLat = m / 111320
    const dLon = m / (111320 * Math.cos(lat * rad))
    const out = L.latLngBounds([b.getSouth() - dLat, b.getWest() - dLon], [b.getNorth() + dLat, b.getEast() + dLon])
    if (!estimateArea(out, 'wide').tooBig) return out
  }
  return null
}

/**
 * Peso in più della base attorno a una zona in dettaglio: { mb, nm } o null.
 * Dentro la zona i tasselli della base ci sono già (il dettaglio li comprende)
 */
export function estimateSurround(shape) {
  const around = surroundBounds(shape)
  if (!around) return null
  const b = Array.isArray(shape) ? polyBounds(shape) : shape
  const nm = Math.round(((around.getNorth() - b.getNorth()) * 111320) / 1852)
  return { mb: Math.max(0, estimateArea(around, 'wide').mb - estimateArea(shape, 'wide').mb), nm }
}

// Medie viste sulle rotte scaricate: pochi KB a tassello raster, di più
// per la costa OSM e per le griglie di profondità (blocchi da ~15 km)
const AVG_TILE_BYTES = 4500
const AVG_WATER_BYTES = 60000
const AVG_BLOCK_BYTES = 130000
const AVG_SHOM_BYTES = 80000 // tasselli del rilievo da 512 px (in mare aperto molto meno)
const AVG_CHART_BYTES = 35000 // Carta TIMONE sotto costa: base Open Waters (terra, strade) e fondali
const CHART_DOCS_BYTES = 5e6 // stile, simboli e caratteri della carta, una volta sola

/**
 * Quanto pesa una zona prima di scaricarla, al livello dato: { tiles, mb,
 * tooBig }. Oltre il tetto di tasselli del livello è troppo grande.
 */
export function estimateArea(shape, level = 'detail') {
  const lv = LEVELS[level]
  const plan = areaPlan(shape, lv)
  const count = ([z0, z1]) => {
    let n = 0
    for (let z = z0; z <= z1; z++) n += plan.tiles(z, 0).length
    return n
  }
  // Con la Carta TIMONE non si scaricano le immagini di segnali e batimetria
  const tiles = mapLayers.timoneChart ? 0 : count(lv.seamarks) + count(lv.bathy)
  const water = count(lv.water)
  const blockKeys = new Set()
  for (const v of plan.views) {
    for (let bx = blockIndex(v.getWest()); bx <= blockIndex(v.getEast()); bx++) {
      for (let by = blockIndex(v.getSouth()); by <= blockIndex(v.getNorth()); by++) blockKeys.add(`${bx},${by}`)
    }
  }
  const blocks = blockKeys.size
  let shom = 0
  if (mapLayers.shomRelief?._map && lv.hd) {
    const [z0, z1] = SHOM_OFFLINE_ZOOMS.area
    for (let z = z0; z <= z1; z++) shom += plan.tiles(z, 0, 512).filter((t) => shomTileUrl(t.z, t.x, t.y)).length
  }
  const chart = mapLayers.timoneChart ? chartTileCount((z, ts) => plan.tiles(z, 0, ts), lv.chart) : 0
  const mb = (tiles * AVG_TILE_BYTES + water * AVG_WATER_BYTES + blocks * AVG_BLOCK_BYTES + shom * AVG_SHOM_BYTES + (chart ? chart * AVG_CHART_BYTES + CHART_DOCS_BYTES : 0)) / 1e6
  // Troppo grande: col raster i tasselli di segnali e batimetria, con la
  // Carta TIMONE i suoi (per sorgente)
  const load = mapLayers.timoneChart ? chart / 3 : tiles
  return { tiles: mapLayers.timoneChart ? chart : tiles, mb, tooBig: load > lv.maxTiles }
}

/** Spazio usato dall'app (MB) e disponibile, se il browser lo dice */
export async function storageUsage() {
  const est = await navigator.storage?.estimate?.().catch(() => null)
  return est ? { usedMb: est.usage / 1e6, quotaMb: est.quota / 1e6 } : null
}

/** Cancella tutte le carte scaricate per le rotte */
export async function clearOffline() {
  await storeClearArea('offline')
  await caches.delete(OFFLINE_CACHE) // quelle salvate prima del nuovo archivio
  localStorage.removeItem(META_KEY)
  window.dispatchEvent(new Event(OFFLINE_EVENT))
}
