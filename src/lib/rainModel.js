import { CELL, rainMotion } from './rainRadar.js'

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
 */

const WCS = 'https://maps.dwd.de/geoserver/dwd/wcs'
const COVERAGE = 'dwd__Icon-eu_reg00625_fd_sl_TOTPREC01H'
const DOMAIN = { west: -23.5, south: 29.5, east: 62.5, north: 70.5 }
const HOUR = 3600000
const TIMEOUT_MS = 20000
const KEEP_MS = 2 * HOUR
const RUN_EVERY = 6 * HOUR // corse alle 00, 06, 12 e 18 UTC, pronte dopo 3-5 ore
const RUN_CHECK_MS = 20 * 60000
const RETRY_MS = 8000 // dopo un errore; ogni richiesta ha già un secondo tentativo
const MAX_FIELDS = 40

// TIFF non compresso con numeri in virgola mobile (quello che manda il server)
export function readFloatTiff(buf) {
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
  if ((tags[259]?.[0] ?? 1) !== 1 || (bits !== 64 && bits !== 32)) throw new Error('TIFF non previsto')
  const bytes = bits / 8
  const values = new Float32Array(width * height)
  const tiled = !!tags[324]
  const bw = tiled ? tags[322][0] : width
  const bh = tiled ? tags[323][0] : tags[278]?.[0] ?? height
  const offsets = tags[324] || tags[273]
  const across = Math.ceil(width / bw)
  offsets.forEach((off, k) => {
    const x0 = (k % across) * bw
    const y0 = Math.floor(k / across) * bh
    for (let y = 0; y < bh && y0 + y < height; y++) {
      for (let x = 0; x < bw && x0 + x < width; x++) {
        const p = off + (y * bw + x) * bytes
        const n = bytes === 8 ? v.getFloat64(p, le) : v.getFloat32(p, le)
        values[(y0 + y) * width + x0 + x] = n > 0 && n < 1000 ? n : 0
      }
    }
  })
  // Posizione: matrice intera (GeoServer), o passo e punto di aggancio
  const m = tags[34264]
  if (m) return { width, height, values, west: m[3], north: m[7], dx: m[0], dy: -m[5] }
  const [sx, sy] = tags[33550]
  const tie = tags[33922]
  return { width, height, values, west: tie[3] - tie[0] * sx, north: tie[4] + tie[1] * sy, dx: sx, dy: sy }
}

const fields = new Map() // "zona|ora" → { at, promise, field }

/** Riquadro in gradi interi che contiene la zona, dentro il modello; null se è fuori. */
export function modelBox({ west, south, east, north }) {
  const b = {
    west: Math.max(DOMAIN.west, Math.floor(west)),
    south: Math.max(DOMAIN.south, Math.floor(south)),
    east: Math.min(DOMAIN.east, Math.ceil(east)),
    north: Math.min(DOMAIN.north, Math.ceil(north)),
  }
  return b.east - b.west >= 1 && b.north - b.south >= 1 ? b : null
}

const isTiff = (buf) => buf.byteLength > 8 && [0x4949, 0x4d4d].includes(new DataView(buf).getUint16(0))

function request(box, endMs, run, extra = {}) {
  const q = new URLSearchParams({ service: 'WCS', version: '2.0.1', request: 'GetCoverage', coverageId: COVERAGE, format: 'image/tiff', ...extra })
  q.append('subset', `Long(${box.west},${box.east})`)
  q.append('subset', `Lat(${box.south},${box.north})`)
  q.append('subset', `time("${new Date(endMs).toISOString()}")`)
  q.append('subset', `REFERENCE_TIME("${new Date(run).toISOString()}")`)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  return fetch(`${WCS}?${q}`, { signal: ctrl.signal })
    .then((r) => (r.ok || r.status < 500 ? r.arrayBuffer() : Promise.reject(new Error(`DWD ${r.status}`))))
    .finally(() => clearTimeout(timer))
}

// In barca la rete va e viene: un errore solo non toglie la previsione
const twice = (job) => job().catch(() => new Promise((r) => setTimeout(r, 1500)).then(job))

// L'ultima corsa pubblicata: si prova la più recente su un grado solo, poi
// quelle prima. Se c'è la rete ma non risponde nessuna, null.
let run = { at: 0, promise: null, value: null }
function latestRun(box) {
  if (run.promise && Date.now() - run.at < (run.value === null ? RETRY_MS : RUN_CHECK_MS)) return run.promise
  const before = run.value
  const entry = { at: Date.now(), value: undefined }
  entry.promise = (async () => {
    const probe = { west: box.west, east: box.west + 1, south: box.south, north: box.south + 1 }
    const end = Math.ceil(Date.now() / HOUR) * HOUR
    const newest = Math.floor((Date.now() - 2 * HOUR) / RUN_EVERY) * RUN_EVERY
    for (let k = 0; k < 5; k++) {
      const r = newest - k * RUN_EVERY
      if (r === before) return r
      if (isTiff(await twice(() => request(probe, end, r)))) return r
    }
    return null
  })()
    .catch(() => before ?? null)
    .then((r) => (entry.value = r))
  run = entry
  return entry.promise
}

/** Campo dell'ora che finisce a `endMs`, se è già arrivato; non scarica niente. */
export function modelHourReady(box, endMs) {
  return fields.get(`${box.west},${box.south},${box.east},${box.north}|${endMs}`)?.field || null
}

/** Campo dell'ora che finisce a `endMs` (ora intera). null se non si scarica. */
export function modelHour(box, endMs) {
  const key = `${box.west},${box.south},${box.east},${box.north}|${endMs}`
  const hit = fields.get(key)
  if (hit && Date.now() - hit.at < (hit.field === null ? RETRY_MS : KEEP_MS)) return hit.promise
  // Vista larga (mezza Europa): un punto su due o su quattro basta
  const wide = Math.max(box.east - box.west, box.north - box.south)
  const extra = wide > 14 ? { scaleFactor: wide > 28 ? '0.25' : '0.5' } : {}
  const entry = { at: Date.now(), field: undefined }
  entry.promise = latestRun(box)
    .then((r) => (r === null ? Promise.reject(new Error('nessuna corsa')) : twice(() => request(box, endMs, r, extra).then(readFloatTiff))))
    .catch(() => null)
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

// Movimento tra due ore: lo stesso confronto del radar, sulle maglie del modello
const motions = new WeakMap() // campo → Map(campo dopo → promessa)
function motionBetween(a, b) {
  if (!motions.has(a)) motions.set(a, new Map())
  const known = motions.get(a)
  if (!known.has(b)) {
    const grid = (f) => {
      let wet = 0
      const v = Float32Array.from(f.values, (mm) => (mm >= 0.3 ? (wet++, Math.log(1 + mm * 3)) : 0))
      return { w: f.width, h: f.height, v, wet }
    }
    known.set(b, rainMotion([{ t: 0, grid: grid(a) }, { t: HOUR, grid: grid(b) }], (a.dy * 111.2) / CELL).catch(() => null))
  }
  return known.get(b)
}

const MESH = 8 // maglie tra due punti del movimento: in mezzo si interpola
// Il campo spostato di `hours` col movimento dato
function shifted(f, motion, hours) {
  const mw = Math.ceil(f.width / MESH) + 1
  const mh = Math.ceil(f.height / MESH) + 1
  const ux = new Float32Array(mw * mh)
  const uy = new Float32Array(mw * mh)
  for (let j = 0; j < mh; j++) {
    for (let i = 0; i < mw; i++) {
      const m = motion.at(i * MESH * CELL, j * MESH * CELL)
      ux[j * mw + i] = (m.vx / CELL) * hours
      uy[j * mw + i] = (m.vy / CELL) * hours
    }
  }
  const mix = (a, i, tx, ty) => (a[i] * (1 - tx) + a[i + 1] * tx) * (1 - ty) + (a[i + mw] * (1 - tx) + a[i + mw + 1] * tx) * ty
  const values = new Float32Array(f.values.length)
  for (let y = 0; y < f.height; y++) {
    const j = Math.floor(y / MESH)
    for (let x = 0; x < f.width; x++) {
      const i = Math.floor(x / MESH)
      const k = j * mw + i
      const tx = x / MESH - i
      const ty = y / MESH - j
      // Fuori dal campo si prende il bordo: meglio che un buco asciutto
      const sx = Math.max(0, Math.min(f.width - 1.001, x - mix(ux, k, tx, ty)))
      const sy = Math.max(0, Math.min(f.height - 1.001, y - mix(uy, k, tx, ty)))
      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      const p = y0 * f.width + x0
      const fx = sx - x0
      const fy = sy - y0
      const v = f.values
      values[y * f.width + x] = (v[p] * (1 - fx) + v[p + 1] * fx) * (1 - fy) + (v[p + f.width] * (1 - fx) + v[p + f.width + 1] * fx) * fy
    }
  }
  return { ...f, values }
}

/**
 * Le due ore attorno a un istante portate tutte e due lì: la prima avanti, la
 * seconda indietro, così le stesse macchie si sovrappongono. parts: [{ field, w }]
 */
export async function morph(parts) {
  if (parts.length < 2) return parts
  const [a, b] = parts
  const motion = await motionBetween(a.field, b.field)
  if (!motion) return parts
  return [{ field: shifted(a.field, motion, b.w), w: a.w }, { field: shifted(b.field, motion, -a.w), w: b.w }]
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

/**
 * Disegna i campi sfumati [{ field, w }] su un canvas in Mercatore.
 * latAt(y), lonAt(x): coordinate dei pixel.
 */
export function drawModel(canvas, parts, latAt, lonAt) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')
  const img = ctx.createImageData(width, height)
  const d = img.data
  for (let y = 0; y < height; y++) {
    const lat = latAt(y)
    for (let x = 0; x < width; x++) {
      let mm = 0
      for (const p of parts) mm += p.w * fieldAt(p.field, lat, lonAt(x))
      if (mm < MODEL_WET_MM) continue
      let k = 0
      while (k < STEPS.length - 1 && mm >= STEPS[k + 1][0]) k++
      const c = STEPS[k]
      const o = (y * width + x) * 4
      d[o] = c[1]
      d[o + 1] = c[2]
      d[o + 2] = c[3]
      d[o + 3] = c[4]
    }
  }
  ctx.putImageData(img, 0, 0)
}
