import { rainMotion } from './rainJobs.js'
import { CELL } from './rainRadar.js'
import { storeGet, storePut, storeTrim } from './tileStore.js'

/*
 * Pioggia prevista, ora per ora fino a tre giorni: modello ICON-EU del
 * servizio meteo tedesco (DWD, dati aperti, maglie di ~6 km), come valori in
 * mm e non come immagine: i colori sono quelli del radar. Ogni campo è la
 * pioggia caduta nell'ora che finisce lì; tra un'ora e l'altra le macchie si
 * spostano (morph), sfumarle le allargava e le sbiadiva.
 *
 * Si colora da mezzo millimetro: il modello spalma pioviggini che il radar non
 * vede. 19/12/2026, sette zone d'Europa: radar visibile sul 22% della
 * superficie; modello da 0,1 mm 29% (Liguria 60 contro 35), da 0,5 mm 15%
 * (Liguria 37), e indovina altrettanto.
 *
 * La corsa del modello (REFERENCE_TIME) va sempre detta: senza, il server dà la
 * più vecchia che ha, di un giorno e mezzo prima (19/12/2026: mappa uguale a
 * quella ufficiale al 98% con la corsa giusta, al 50% senza).
 *
 * Il server va a momenti: la stessa ora in 0,2 secondi o in 12 (20/12/2026).
 * Perciò le ore scaricate restano sul dispositivo: riaprendo si vedono subito,
 * anche senza rete, e si richiedono solo quando esce una corsa nuova.
 */

const WCS = 'https://maps.dwd.de/geoserver/dwd/wcs'
const COVERAGE = 'dwd__Icon-eu_reg00625_fd_sl_TOTPREC01H'
const DOMAIN = { west: -23.5, south: 29.5, east: 62.5, north: 70.5 }
const HOUR = 3600000
const TIMEOUT_MS = 20000
const FIRST_TIMEOUT_MS = 14000
const MIN_TIMEOUT_MS = 5000
const KEEP_MS = 2 * HOUR
const RUN_EVERY = 6 * HOUR // corse alle 00, 06, 12 e 18 UTC, pronte dopo 3-5 ore
const RUN_CHECK_MS = 20 * 60000
const RUN_AGAIN_MS = 60000
const RETRY_MS = 8000 // dopo un errore; ogni richiesta ha già un secondo tentativo
const MAX_FIELDS = 160 // tre giorni, su due zone
const SNAP = 4 // gradi: spostando la carta di poco la zona è la stessa, già scaricata
const SAVED_MAX = 400 // ore tenute sul dispositivo, ~20 KB l'una
const SAVED_OLD_MS = 36 * HOUR // corse più vecchie non si mostrano

// Compressi pesano 13 volte meno (tre giorni: 1 MB invece di 12). Safari li
// apre dalla 16.4; prima si chiedono interi
const CAN_INFLATE = typeof DecompressionStream !== 'undefined'
const inflate = (bytes) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()

// TIFF con numeri in virgola mobile, compresso (deflate) o no
export async function readFloatTiff(buf) {
  const v = new DataView(buf)
  const le = v.getUint16(0) === 0x4949
  if (!le && v.getUint16(0) !== 0x4d4d) throw new Error('non è un TIFF')
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 12: 8 }
  const tags = {}
  const ifd = v.getUint32(4, le)
  for (let i = 0, n = v.getUint16(ifd, le); i < n; i++) {
    const e = ifd + 2 + i * 12
    const type = v.getUint16(e + 2, le)
    const count = v.getUint32(e + 4, le)
    if (!SIZE[type] || type === 2) continue
    const at = SIZE[type] * count > 4 ? v.getUint32(e + 8, le) : e + 8
    tags[v.getUint16(e, le)] = Array.from({ length: count }, (_, k) => {
      const p = at + k * SIZE[type]
      return type === 3 ? v.getUint16(p, le) : type === 4 ? v.getUint32(p, le) : type === 12 ? v.getFloat64(p, le) : v.getUint8(p)
    })
  }
  const width = tags[256][0]
  const height = tags[257][0]
  const bits = tags[258][0]
  const zip = [8, 32946].includes(tags[259]?.[0])
  if ((!zip && (tags[259]?.[0] ?? 1) !== 1) || (tags[317]?.[0] ?? 1) !== 1 || (bits !== 64 && bits !== 32)) throw new Error('TIFF non previsto')
  const bytes = bits / 8
  const values = new Float32Array(width * height)
  const tiled = !!tags[324]
  const bw = tiled ? tags[322][0] : width
  const bh = tiled ? tags[323][0] : tags[278]?.[0] ?? height
  const offsets = tags[324] || tags[273]
  const sizes = tags[325] || tags[279]
  const across = Math.ceil(width / bw)
  for (let k = 0; k < offsets.length; k++) {
    const d = zip ? new DataView(await inflate(buf.slice(offsets[k], offsets[k] + sizes[k]))) : v
    const off = zip ? 0 : offsets[k]
    const x0 = (k % across) * bw
    const y0 = Math.floor(k / across) * bh
    for (let y = 0; y < bh && y0 + y < height; y++) {
      for (let x = 0; x < bw && x0 + x < width; x++) {
        const p = off + (y * bw + x) * bytes
        const n = bytes === 8 ? d.getFloat64(p, le) : d.getFloat32(p, le)
        values[(y0 + y) * width + x0 + x] = n > 0 && n < 1000 ? n : 0
      }
    }
  }
  // Posizione: matrice intera (GeoServer), o passo e punto di aggancio
  const m = tags[34264]
  if (m) return { width, height, values, west: m[3], north: m[7], dx: m[0], dy: -m[5] }
  const [sx, sy] = tags[33550]
  const tie = tags[33922]
  return { width, height, values, west: tie[3] - tie[0] * sx, north: tie[4] + tie[1] * sy, dx: sx, dy: sy }
}

const fields = new Map() // "zona|ora" → { at, promise, field, run, absent }
const keyOf = (box, endMs) => `${box.west},${box.south},${box.east},${box.north}|${endMs}`

/** Riquadro a passi di 4 gradi che contiene la zona, dentro il modello; null se è fuori. */
export function modelBox({ west, south, east, north }) {
  const b = {
    west: Math.max(DOMAIN.west, Math.floor(west / SNAP) * SNAP),
    south: Math.max(DOMAIN.south, Math.floor(south / SNAP) * SNAP),
    east: Math.min(DOMAIN.east, Math.ceil(east / SNAP) * SNAP),
    north: Math.min(DOMAIN.north, Math.ceil(north / SNAP) * SNAP),
  }
  return b.east - b.west >= 1 && b.north - b.south >= 1 ? b : null
}

const isTiff = (buf) => buf.byteLength > 8 && [0x4949, 0x4d4d].includes(new DataView(buf).getUint16(0))

// Ogni tanto il server tiene appesa una richiesta (50 secondi e poi errore) e la
// stessa, rifatta, arriva in uno: il primo tentativo dura quattro volte il
// solito tempo di risposta, il secondo ha tutto il tempo
let usualMs = null
const patience = () => (usualMs === null ? FIRST_TIMEOUT_MS : Math.max(MIN_TIMEOUT_MS, Math.min(TIMEOUT_MS, usualMs * 4)))

function request(box, endMs, run, extra = {}, timeout = patience()) {
  const began = performance.now()
  const q = new URLSearchParams({ service: 'WCS', version: '2.0.1', request: 'GetCoverage', coverageId: COVERAGE, format: 'image/tiff', ...(CAN_INFLATE ? { compression: 'DEFLATE' } : {}), ...extra })
  q.append('subset', `Long(${box.west},${box.east})`)
  q.append('subset', `Lat(${box.south},${box.north})`)
  q.append('subset', `time("${new Date(endMs).toISOString()}")`)
  q.append('subset', `REFERENCE_TIME("${new Date(run).toISOString()}")`)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  return fetch(`${WCS}?${q}`, { signal: ctrl.signal })
    .then((r) => (r.ok || r.status === 400 || r.status === 404 ? r.arrayBuffer() : Promise.reject(new Error(`DWD ${r.status}`))))
    .then((buf) => {
      const ms = performance.now() - began
      usualMs = usualMs === null ? ms : usualMs * 0.8 + ms * 0.2
      return buf
    })
    .finally(() => clearTimeout(timer))
}

// In barca la rete va e viene: un errore solo non toglie la previsione
const twice = (job) => job().catch(() => new Promise((r) => setTimeout(r, 300)).then(() => job(TIMEOUT_MS)))

// La corsa da chiedere, senza aspettare: quella di almeno sei ore fa è già
// uscita. Se ce n'è una più nuova lo si chiede intanto, su un grado solo, e
// vale dalle ore seguenti. (Chiederlo prima di scaricare erano due attese in
// fila: col server lento il PLAY restava fermo 18 secondi.)
let run = null
let runCheckedAt = 0
let runCheck = null
const safeRun = () => Math.floor((Date.now() - RUN_EVERY) / RUN_EVERY) * RUN_EVERY
function currentRun(box) {
  if (run === null || run < safeRun()) run = safeRun()
  const newest = Math.floor((Date.now() - 2 * HOUR) / RUN_EVERY) * RUN_EVERY
  if (newest > run && !runCheck && Date.now() - runCheckedAt > RUN_CHECK_MS) {
    const probe = { west: box.west, east: box.west + 1, south: box.south, north: box.south + 1 }
    runCheck = request(probe, Math.ceil(Date.now() / HOUR) * HOUR, newest)
      .then((buf) => {
        runCheckedAt = Date.now()
        if (isTiff(buf)) run = Math.max(run, newest)
      })
      .catch(() => {})
      .finally(() => {
        runCheck = null
      })
  }
  return run
}

// Un campo già arrivato per una zona più grande che contiene questa: spostando
// o avvicinando la carta non si riscarica niente. Mai più rado di quello giusto
const wideOf = (box) => Math.max(box.east - box.west, box.north - box.south)
const scaleOf = (box) => (wideOf(box) > 32 ? 4 : wideOf(box) > 20 ? 2 : 1)
const boxes = new Map() // "zona" → zona
function covering(box, endMs) {
  let best = null
  for (const b of boxes.values()) {
    if (!contains(b, box) || scaleOf(b) > scaleOf(box)) continue
    const f = fields.get(keyOf(b, endMs))?.field
    if (f && (!best || f.run > best.run)) best = f
  }
  return best
}

/** Campo dell'ora che finisce a `endMs` senza scaricare: undefined se non c'è ancora, null se non è arrivato. */
export function modelHourReady(box, endMs) {
  const own = fields.get(keyOf(box, endMs))?.field
  return own || covering(box, endMs) || own
}

/** Stessa griglia: solo così due ore si possono fondere */
export const sameGrid = (a, b) => a.width === b.width && a.height === b.height && a.west === b.west && a.north === b.north

/** Secondi medi per ora scaricata, per il registro del PLAY */
export const serverStats = { hours: 0, ms: 0, failed: 0 }

/** Il server ha risposto che quell'ora non c'è (oltre la fine del modello). */
export function modelHourAbsent(box, endMs) {
  return !!fields.get(keyOf(box, endMs))?.absent
}

// Le zone salvate: aprendo TIMONE più da vicino valgono le ore di quella grande
const BOXES_KEY = 'timone.rainBoxes'
const MAX_BOXES = 5
const contains = (b, box) => b.west <= box.west && b.south <= box.south && b.east >= box.east && b.north >= box.north
function savedBoxes() {
  try {
    return JSON.parse(localStorage.getItem(BOXES_KEY)) || []
  } catch {
    return []
  }
}
function rememberBox(box) {
  try {
    const rest = savedBoxes().filter((b) => keyOf(b, '') !== keyOf(box, ''))
    localStorage.setItem(BOXES_KEY, JSON.stringify([box, ...rest].slice(0, MAX_BOXES)))
  } catch {
    // niente da ricordare
  }
}

async function readSaved(box, endMs) {
  const key = keyOf(box, endMs)
  if (fields.get(key)?.field) return true
  try {
    const hit = await storeGet(`rain:${key}`)
    const r = Number(hit?.type)
    if (!r || Date.now() - r > SAVED_OLD_MS) return false
    const field = { ...(await readFloatTiff(hit.blob)), run: r }
    const now = fields.get(key)
    if (now?.field) return true
    if (now) Object.assign(now, { field, run: r }) // la richiesta è già partita: intanto si vede questa
    else fields.set(key, { at: 0, promise: Promise.resolve(field), field, run: r })
    boxes.set(keyOf(box, ''), box)
    if (run === null || run < r) run = r
    return true
  } catch {
    return false // archivio non disponibile: si scarica
  }
}

/** Le ore già sul dispositivo, pronte subito; poi modelHour chiede quelle nuove. */
export async function savedHours(box, ends) {
  const larger = savedBoxes().filter((b) => keyOf(b, '') !== keyOf(box, '') && contains(b, box) && scaleOf(b) <= scaleOf(box))
  await Promise.all(
    ends.map(async (endMs) => {
      for (const b of [box, ...larger]) if (await readSaved(b, endMs)) return
    })
  )
}
/** Toglie dal dispositivo le ore più vecchie oltre il tetto. */
export const trimSavedHours = () => storeTrim('rain', SAVED_MAX).catch(() => {})

/** Campo dell'ora che finisce a `endMs` (ora intera). null se non si scarica. */
export function modelHour(box, endMs) {
  const key = keyOf(box, endMs)
  const hit = fields.get(key)
  const age = Date.now() - (hit?.at ?? 0)
  // Uscita una corsa nuova l'ora si richiede; quella di prima intanto si vede
  const outdated = hit?.absent ? hit.asked < run : hit?.field && hit.field.run < run && age > RUN_AGAIN_MS
  if (hit && !outdated && age < (hit.absent ? RUN_CHECK_MS : hit.field === null ? RETRY_MS : KEEP_MS)) return hit.promise
  boxes.set(keyOf(box, ''), box)
  // Vista larga (mezza Europa): un punto su due o su quattro basta
  const scale = scaleOf(box)
  const extra = scale > 1 ? { scaleFactor: String(1 / scale) } : {}
  // Intanto resta quello che c'era: il campo della corsa prima, o "non arrivata"
  const entry = { at: Date.now(), field: hit?.field, run: hit?.run, absent: false }
  // Il modello arriva a 78 ore dalla sua corsa: le ultime dei tre giorni possono
  // non esserci ancora, e il server risponde con un testo. Riprovare non serve
  const load = async () => {
    let r = (entry.asked = currentRun(box))
    if (entry.field && entry.run >= r) return entry.field
    const cover = covering(box, endMs)
    if (cover && cover.run >= r) return cover
    const asked = performance.now()
    const ask = (which) =>
      twice((timeout) => request(box, endMs, which, extra, timeout)).catch((e) => {
        serverStats.failed++
        throw e
      })
    let buf = await ask(r)
    // Entro le 72 ore c'è sempre: se manca, la corsa è in ritardo e vale quella prima
    if (!isTiff(buf) && !entry.field && endMs - r <= 72 * HOUR) buf = await ask((r -= RUN_EVERY))
    serverStats.hours++
    serverStats.ms += performance.now() - asked
    if (!isTiff(buf)) {
      entry.absent = !entry.field
      return entry.field || null
    }
    const field = { ...(await readFloatTiff(buf)), run: r }
    entry.run = r
    storePut(`rain:${key}`, buf, String(r), 'rain').catch(() => {}) // spazio pieno: resta in memoria
    if (savedBoxes()[0] === undefined || keyOf(savedBoxes()[0], '') !== keyOf(box, '')) rememberBox(box)
    return field
  }
  entry.promise = load()
    .catch(() => entry.field || null)
    .then((f) => (entry.field = f))
  fields.set(key, entry)
  if (fields.size > MAX_FIELDS) fields.delete(fields.keys().next().value)
  return entry.promise
}

/** Le due ore da sfumare a un istante: ognuna vale a metà della sua ora. [{ end, w }] */
export function hoursAt(ms) {
  const x = ms / HOUR + 0.5 // l'ora che finisce a k ha il centro a k − ½
  const k = Math.floor(x)
  const w = x - k
  return [{ end: k * HOUR, w: 1 - w }, { end: (k + 1) * HOUR, w }].filter((h) => h.w > 0.02)
}

// Movimento tra due ore: lo stesso confronto del radar, su maglie doppie
// (~14 km: qualche millisecondo invece di trecento)
const COARSE = 2
const motions = new WeakMap() // campo → { next, promise, motion (undefined = in calcolo) }
function coarse(f) {
  const w = Math.floor(f.width / COARSE)
  const h = Math.floor(f.height / COARSE)
  const v = new Float32Array(w * h)
  let wet = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * COARSE * f.width + x * COARSE
      const mm = (f.values[p] + f.values[p + 1] + f.values[p + f.width] + f.values[p + f.width + 1]) / 4
      if (mm >= 0.3) {
        v[y * w + x] = Math.log(1 + mm * 3)
        wet++
      }
    }
  }
  return { w, h, v, wet }
}
/**
 * Calcola (una volta) il movimento tra due ore vicine. Se è già in calcolo si
 * aspetta quello: tornando subito, chi ridisegna "quando è pronto" girava a
 * vuoto all'infinito e non lo lasciava mai finire.
 */
export function prepareMotion(a, b) {
  const known = motions.get(a)
  if (known?.next === b) return known.promise
  const entry = { next: b, motion: undefined }
  motions.set(a, entry)
  const grids = [{ t: 0, grid: coarse(a) }, { t: HOUR, grid: coarse(b) }]
  entry.promise = rainMotion(grids, (a.dy * 111.2 * COARSE) / CELL, 32)
    .then((m) => {
      entry.motion = m
    })
  return entry.promise
}

const MESH = 8 // maglie tra due punti del movimento: in mezzo si interpola
const meshes = new WeakMap() // movimento → maglie all'ora sui punti della rete: uguali per tutta l'ora
function meshOf(motion, f) {
  let m = meshes.get(motion)
  if (m) return m
  const mw = Math.ceil(f.width / MESH) + 1
  const mh = Math.ceil(f.height / MESH) + 1
  m = { mw, ux: new Float32Array(mw * mh), uy: new Float32Array(mw * mh) }
  for (let j = 0; j < mh; j++) {
    for (let i = 0; i < mw; i++) {
      const at = motion.at((i * MESH * CELL) / COARSE, (j * MESH * CELL) / COARSE)
      m.ux[j * mw + i] = (at.vx * COARSE) / CELL
      m.uy[j * mw + i] = (at.vy * COARSE) / CELL
    }
  }
  meshes.set(motion, m)
  return m
}

// Il campo spostato di `hours` col movimento dato
function shifted(f, motion, hours) {
  const { mw, ux, uy } = meshOf(motion, f)
  const values = new Float32Array(f.values.length)
  const v = f.values
  const w = f.width
  const maxX = w - 1.001
  const maxY = f.height - 1.001
  // Il movimento della riga ai punti della maglia, poi in mezzo si avanza a passi uguali
  const rx = new Float32Array(mw)
  const ry = new Float32Array(mw)
  for (let y = 0; y < f.height; y++) {
    const j = Math.floor(y / MESH)
    const ty = y / MESH - j
    for (let i = 0; i < mw; i++) {
      const k = j * mw + i
      rx[i] = (ux[k] + (ux[k + mw] - ux[k]) * ty) * hours
      ry[i] = (uy[k] + (uy[k + mw] - uy[k]) * ty) * hours
    }
    for (let x = 0; x < w; x++) {
      const i = (x / MESH) | 0
      const tx = x / MESH - i
      // Fuori dal campo si prende il bordo: meglio che un buco asciutto
      let sx = x - (rx[i] + (rx[i + 1] - rx[i]) * tx)
      let sy = y - (ry[i] + (ry[i + 1] - ry[i]) * tx)
      sx = sx < 0 ? 0 : sx > maxX ? maxX : sx
      sy = sy < 0 ? 0 : sy > maxY ? maxY : sy
      const x0 = sx | 0
      const y0 = sy | 0
      const p = y0 * w + x0
      const a = v[p]
      const b = v[p + 1]
      const c = v[p + w]
      const d = v[p + w + 1]
      if (a === 0 && b === 0 && c === 0 && d === 0) continue
      const fx = sx - x0
      values[y * w + x] = (a + (b - a) * fx) * (1 - sy + y0) + (c + (d - c) * fx) * (sy - y0)
    }
  }
  return { ...f, values }
}

/**
 * Le due ore attorno a un istante portate tutte e due lì: la prima avanti, la
 * seconda indietro, così le stesse macchie si sovrappongono. parts: [{ field, w }].
 * null se il movimento non è ancora calcolato (prepareMotion).
 */
export function morph(parts) {
  if (parts.length < 2) return parts
  const [a, b] = parts
  const known = motions.get(a.field)
  if (known?.next !== b.field || known.motion === undefined) return null
  if (!known.motion) return parts
  return [{ field: shifted(a.field, known.motion, b.w), w: a.w }, { field: shifted(b.field, known.motion, -a.w), w: b.w }]
}

/** mm/ora in un punto del campo, interpolato */
export function fieldAt(f, lat, lon) {
  const x = (lon - f.west) / f.dx - 0.5
  const y = (f.north - lat) / f.dy - 0.5
  if (x < -0.5 || y < -0.5 || x > f.width - 0.5 || y > f.height - 0.5) return 0
  const x0 = Math.max(0, Math.min(f.width - 2, Math.floor(x)))
  const y0 = Math.max(0, Math.min(f.height - 2, Math.floor(y)))
  const tx = Math.max(0, Math.min(1, x - x0))
  const ty = Math.max(0, Math.min(1, y - y0))
  const i = y0 * f.width + x0
  const v = f.values
  return (v[i] * (1 - tx) + v[i + 1] * tx) * (1 - ty) + (v[i + f.width] * (1 - tx) + v[i + f.width + 1] * tx) * ty
}

export const MODEL_WET_MM = 0.5
// Colori del radar RainViewer, da quanti mm/ora: [mm, r, g, b, opacità]. A
// gradini e col bordo netto, come il radar: le sfumature sembravano nebbia
const STEPS = [
  [MODEL_WET_MM, 110, 198, 228, 215],
  [1, 45, 160, 208, 225],
  [2, 10, 120, 175, 232],
  [3.5, 0, 88, 138, 236],
  [5, 0, 66, 102, 240],
  [7, 255, 226, 60, 244],
  [11, 255, 170, 20, 246],
  [17, 255, 110, 20, 248],
  [26, 240, 45, 20, 250],
  [50, 185, 25, 150, 255],
]

const PALETTE = Uint32Array.from(STEPS, ([, r, g, b, a]) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0)
// Colore per ogni mezzo millimetro: le soglie sono tutte multiple di 0,5
const LEVEL = Uint32Array.from({ length: STEPS[STEPS.length - 1][0] * 2 + 1 }, (_, i) => PALETTE[STEPS.filter(([mm]) => mm <= i / 2).length - 1] ?? 0)
/**
 * Disegna i campi [{ field, w }] (stessa griglia) su un canvas in Mercatore.
 * lats, lons: coordinate delle righe e delle colonne. Gli indici si calcolano
 * una volta per riga e colonna: si ridisegna a ogni passo del cursore.
 */
export function drawModel(canvas, parts, lats, lons) {
  const { width, height } = canvas
  const { width: fw, height: fh, west, north, dx, dy } = parts[0].field
  const axis = (n, pos, size) => {
    const i0 = new Int32Array(n)
    const t = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const p = pos(i)
      const inside = p >= -0.5 && p <= size - 0.5
      i0[i] = inside ? Math.max(0, Math.min(size - 2, Math.floor(p))) : -1
      t[i] = Math.max(0, Math.min(1, p - i0[i]))
    }
    return { i0, t }
  }
  const X = axis(width, (x) => (lons[x] - west) / dx - 0.5, fw)
  const Y = axis(height, (y) => (north - lats[y]) / dy - 0.5, fh)
  // Un campo solo: le due ore pesate insieme
  let v = parts[0].field.values
  if (parts.length > 1 || parts[0].w !== 1) {
    v = new Float32Array(fw * fh)
    for (const p of parts) for (let i = 0; i < v.length; i++) v[i] += p.field.values[i] * p.w
  }
  const ctx = canvas.getContext('2d')
  const img = ctx.createImageData(width, height)
  const out = new Uint32Array(img.data.buffer)
  const line = new Float32Array(fw) // il campo alla latitudine della riga
  const top = LEVEL.length - 1
  for (let y = 0; y < height; y++) {
    if (Y.i0[y] < 0) continue
    const row = Y.i0[y] * fw
    const ty = Y.t[y]
    let max = 0
    for (let c = 0; c < fw; c++) {
      const n = v[row + c] + (v[row + fw + c] - v[row + c]) * ty
      line[c] = n
      if (n > max) max = n
    }
    if (max < MODEL_WET_MM) continue
    const to = y * width
    for (let x = 0; x < width; x++) {
      const c = X.i0[x]
      if (c < 0) continue
      const mm = line[c] + (line[c + 1] - line[c]) * X.t[x]
      if (mm >= MODEL_WET_MM) out[to + x] = LEVEL[mm * 2 < top ? (mm * 2) | 0 : top]
    }
  }
  ctx.putImageData(img, 0, 0)
}
