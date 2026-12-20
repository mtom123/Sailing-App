/*
 * Carta disegnata per il libro di crociera: mare a fasce di profondità (Carta
 * TIMONE), costa e nomi da OpenStreetMap, la traccia sopra. Si disegna su un
 * foglio qualsiasi, alla risoluzione della stampa, senza passare dalla carta
 * sullo schermo. Dove i dati non ci sono resta il mare con la traccia.
 * Illustrazione, non per la navigazione.
 */
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { cartaTile, chartInfo } from './chartCache.js'
import { loadTile, waterRings } from './waterMask.js'

export const INK = '#16324a'
export const ACCENT = '#c4472f'
export const SERIF = 'Baskerville, Palatino, Georgia, serif'
export const SANS = '"Avenir Next", "Helvetica Neue", Arial, sans-serif'
const SEA = '#a9c7d3'
// Fino a che fondale arriva la fascia → colore; si stende dalla più profonda
const DEPTHS = [[2000, SEA], [1000, '#b1cdd8'], [500, '#b9d3dc'], [200, '#c3dae1'], [100, '#cde1e6'], [50, '#d6e8ea'], [20, '#dfeeed'], [10, '#e7f3ef'], [5, '#eff7f1']]
const NEAR = '#d6e8ea' // sotto costa, dove i fondali mancano
const NEAR_ZOOM = 11
const LAND = '#f2ead9'
const COAST = '#8d7f66'
const MAX_DEPTH_TILES = 30
const NM_PER_WORLD = 21638.8 // giro della Terra all'equatore

const mx = (lon) => (lon + 180) / 360
const my = (lat) => {
  const r = (lat * Math.PI) / 180
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2
}
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/** Vista w×h (punti) che contiene tutti i [lat, lon], con margine e mai più stretta di minNm */
export function fitView(points, w, h, { pad = 34, minNm = 2.2 } = {}) {
  const xs = points.map((p) => mx(p[1]))
  const ys = points.map((p) => my(p[0]))
  const lim = (a) => a.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity])
  const [x0, x1] = lim(xs)
  const [y0, y1] = lim(ys)
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  const cos = Math.cos((latOf(cy) * Math.PI) / 180)
  const min = minNm / NM_PER_WORLD / cos
  const scale = Math.min((w - 2 * pad) / Math.max(x1 - x0, min), (h - 2 * pad) / Math.max(y1 - y0, min * 0.6))
  const left = cx - w / 2 / scale
  const top = cy - h / 2 / scale
  return {
    w,
    h,
    scale,
    left,
    top,
    xy: (lat, lon) => [(mx(lon) - left) * scale, (my(lat) - top) * scale],
    ptPerNm: scale / NM_PER_WORLD / cos,
    bounds: { getWest: () => left * 360 - 180, getEast: () => (left + w / scale) * 360 - 180, getNorth: () => latOf(top), getSouth: () => latOf(top + h / scale) },
  }
}

function tilesOf(view, z) {
  const n = 2 ** z
  const c = (v) => Math.max(0, Math.min(n - 1, Math.floor(v * n)))
  const out = []
  for (let x = c(view.left); x <= c(view.left + view.w / view.scale); x++) for (let y = c(view.top); y <= c(view.top + view.h / view.scale); y++) out.push([z, x, y])
  return out
}

async function depthAreas(view, zoom) {
  const info = await chartInfo().catch(() => null)
  if (!info) return []
  let z = Math.max(info.minzoom ?? 5, Math.min(info.maxzoom ?? 14, Math.round(zoom) - 1))
  while (z > (info.minzoom ?? 5) && tilesOf(view, z).length > MAX_DEPTH_TILES) z--
  const tiles = tilesOf(view, z)
  if (tiles.length > MAX_DEPTH_TILES) return []
  const n = 2 ** z
  const parts = await Promise.all(
    tiles.map(async ([, x, y]) => {
      const buf = await cartaTile(z, x, y).catch(() => null)
      const layer = buf?.byteLength ? new VectorTile(new Pbf(new Uint8Array(buf))).layers.depare : null
      const out = []
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i)
        const d = Number(f.properties.d)
        if (!DEPTHS.some(([m]) => m === d)) continue
        const at = (p) => [((x + p.x / f.extent) / n - view.left) * view.scale, ((y + p.y / f.extent) / n - view.top) * view.scale]
        out.push({ d, rings: f.loadGeometry().map((ring) => ring.map(at)) })
      }
      return out
    })
  )
  return parts.flat()
}

async function coast(view, zoom) {
  for (let z = zoom; z > 4; z--) {
    const rings = await waterRings(view.bounds, z)
    if (rings) return { rings, z: Math.max(0, Math.min(14, Math.round(z) - 1)) }
  }
  return null
}

function tracePath(ctx, rings) {
  ctx.beginPath()
  for (const ring of rings) {
    ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
  }
}

function haloText(ctx, text, x, y, color, halo = 'rgba(255,255,255,0.85)', width = 2.6) {
  ctx.lineJoin = 'round'
  ctx.lineWidth = width
  ctx.strokeStyle = halo
  ctx.strokeText(text, x, y)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}

// Etichette che non si coprono: boxes già occupati
function labeller(view) {
  const boxes = []
  const free = (b) => b[0] >= 3 && b[1] >= 3 && b[2] <= view.w - 3 && b[3] <= view.h - 3 && boxes.every((o) => b[2] < o[0] || b[0] > o[2] || b[3] < o[1] || b[1] > o[3])
  return {
    block: (x0, y0, x1, y1) => boxes.push([x0, y0, x1, y1]),
    /** Posto libero per una scritta attorno a un punto: { x, y } (linea di base) o null */
    place(x, y, w, h, gap) {
      for (const [bx, by] of [[x + gap, y - h / 2], [x - gap - w, y - h / 2], [x - w / 2, y - gap - h], [x - w / 2, y + gap], [x + gap, y - gap - h], [x + gap, y + gap], [x - gap - w, y - gap - h], [x - gap - w, y + gap]]) {
        const b = [bx - 1, by, bx + w + 1, by + h]
        if (!free(b)) continue
        boxes.push(b)
        return { x: bx, y: by + h * 0.8 }
      }
      return null
    },
  }
}

const SCALES = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]
function scaleBar(ctx, view) {
  const nm = [...SCALES].reverse().find((s) => s * view.ptPerNm <= 90) ?? SCALES[0]
  const w = nm * view.ptPerNm
  const x = 14
  const y = view.h - 13
  ctx.lineWidth = 3.4
  ctx.strokeStyle = 'rgba(255,255,255,0.7)'
  const line = () => {
    ctx.beginPath()
    ctx.moveTo(x, y - 3)
    ctx.lineTo(x, y)
    ctx.lineTo(x + w, y)
    ctx.lineTo(x + w, y - 3)
    ctx.stroke()
  }
  line()
  ctx.lineWidth = 0.9
  ctx.strokeStyle = INK
  line()
  ctx.font = `500 7px ${SANS}`
  haloText(ctx, nm === 1 ? '1 miglio' : `${String(nm).replace('.', ',')} miglia`, x + 2, y - 5, INK)
}

function north(ctx, view) {
  const x = view.w - 18
  const y = 24
  ctx.fillStyle = INK
  ctx.beginPath()
  ctx.moveTo(x, y - 12)
  ctx.lineTo(x + 4, y + 2)
  ctx.lineTo(x, y - 1)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(x, y - 12)
  ctx.lineTo(x - 4, y + 2)
  ctx.lineTo(x, y - 1)
  ctx.closePath()
  ctx.lineWidth = 0.7
  ctx.strokeStyle = INK
  ctx.stroke()
  ctx.font = `600 7px ${SANS}`
  ctx.fillText('N', x - 2.6, y + 10)
}

/** Freccia del vento nel verso in cui soffia, centrata in (x, y) */
export function windArrow(ctx, x, y, fromDeg, len, color = INK) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(((fromDeg + 180) * Math.PI) / 180)
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = 1
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(0, len / 2)
  ctx.lineTo(0, -len / 2 + 3)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(0, -len / 2 - 1)
  ctx.lineTo(-2.4, -len / 2 + 3.6)
  ctx.lineTo(2.4, -len / 2 + 3.6)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

/**
 * Disegna la carta nell'angolo (0, 0) di ctx, in punti.
 * tracks: [segments], stops: [{ lat, lon, label, number? }], winds: registro
 * del diario, photos: [[lat, lon]]. density: pixel per punto. Ritorna false
 * se la costa non è arrivata.
 */
export async function drawCruiseMap(ctx, view, { density, tracks, stops = [], winds = [], photos = [], frame = true }) {
  const { w, h } = view
  const zoom = Math.log2((view.scale * density) / 256)
  const [areas, sea] = await Promise.all([depthAreas(view, zoom), coast(view, zoom).catch(() => null)])
  const places = sea ? (await Promise.all(tilesOf(view, sea.z).map(([z, x, y]) => loadTile(z, x, y).catch(() => null)))).flatMap((t) => t?.places || []) : []

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.clip()
  ctx.fillStyle = zoom >= NEAR_ZOOM ? NEAR : SEA
  ctx.fillRect(0, 0, w, h)
  for (const [d, color] of DEPTHS) {
    ctx.fillStyle = color
    for (const a of areas) {
      if (a.d !== d) continue
      tracePath(ctx, a.rings)
      ctx.fill()
    }
  }

  // Terra: un foglio pieno da cui si ritaglia il mare. Il bordo è la stessa
  // sagoma scura spostata di poco: ripassare la costa segnerebbe i tasselli
  if (sea) {
    const sheet = (color) => {
      const c = document.createElement('canvas')
      c.width = Math.ceil(w * density)
      c.height = Math.ceil(h * density)
      const g = c.getContext('2d')
      g.scale(density, density)
      g.fillStyle = color
      g.fillRect(0, 0, w, h)
      g.globalCompositeOperation = 'destination-out'
      tracePath(
        g,
        sea.rings.map((r) => r.map(([lat, lon]) => view.xy(lat, lon)))
      )
      g.fill('nonzero')
      return c
    }
    const edge = sheet(COAST)
    for (let k = 0; k < 8; k++) ctx.drawImage(edge, Math.cos((k * Math.PI) / 4) * 0.55, Math.sin((k * Math.PI) / 4) * 0.55, w, h)
    edge.width = edge.height = 0 // Safari iOS: memoria dei fogli
    const land = sheet(LAND)
    ctx.drawImage(land, 0, 0, w, h)
    land.width = land.height = 0
  }

  // Traccia
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  const route = () => {
    for (const segments of tracks) {
      for (const seg of segments) {
        let last = null
        ctx.beginPath()
        seg.forEach((p, i) => {
          const [x, y] = view.xy(p[0], p[1])
          if (!last) ctx.moveTo(x, y)
          else if (i < seg.length - 1 && Math.hypot(x - last[0], y - last[1]) < 0.4) return
          else ctx.lineTo(x, y)
          last = [x, y]
        })
        ctx.stroke()
      }
    }
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.8)'
  ctx.lineWidth = 4.2
  route()
  ctx.strokeStyle = ACCENT
  ctx.lineWidth = 1.8
  route()

  // Dall'angolo della scala e del nord le scritte stanno fuori
  const labels = labeller(view)
  labels.block(0, h - 30, 115, h)
  labels.block(w - 34, 0, w, 40)
  for (const s of stops) {
    const [x, y] = view.xy(s.lat, s.lon)
    labels.block(x - 5, y - 5, x + 5, y + 5)
  }

  // Vento lungo la rotta, di fianco alla traccia e mai fitto
  const drawn = []
  for (const s of winds) {
    if (s.dir == null || !(s.wind >= 1)) continue
    const [x, y] = view.xy(s.lat, s.lon)
    const a = ((s.dir - 90) * Math.PI) / 180 // dal lato da cui soffia
    const px = x + Math.cos(a) * 17
    const py = y + Math.sin(a) * 17
    if (px < 12 || py < 12 || px > w - 12 || py > h - 12 || drawn.some(([u, v]) => Math.hypot(u - px, v - py) < 46)) continue
    drawn.push([px, py])
    labels.block(px - 7, py - 7, px + 7, py + 7)
    windArrow(ctx, px, py, s.dir, Math.min(22, 11 + s.wind * 0.5))
  }

  for (const [lat, lon] of photos) {
    const [x, y] = view.xy(lat, lon)
    ctx.beginPath()
    ctx.arc(x, y, 2.3, 0, 7)
    ctx.fillStyle = '#fff'
    ctx.fill()
    ctx.lineWidth = 1
    ctx.strokeStyle = INK
    ctx.stroke()
  }

  for (const s of stops) {
    const [x, y] = view.xy(s.lat, s.lon)
    ctx.beginPath()
    ctx.arc(x, y, s.number ? 6.2 : 4, 0, 7)
    ctx.fillStyle = ACCENT
    ctx.fill()
    ctx.lineWidth = 1.4
    ctx.strokeStyle = '#fff'
    ctx.stroke()
    if (s.number) {
      ctx.font = `600 7px ${SANS}`
      ctx.textAlign = 'center'
      ctx.fillStyle = '#fff'
      ctx.fillText(String(s.number), x, y + 2.5)
      ctx.textAlign = 'left'
    }
  }
  for (const s of stops) {
    if (!s.label) continue
    const [x, y] = view.xy(s.lat, s.lon)
    ctx.font = `600 8.5px ${SANS}`
    const at = labels.place(x, y, ctx.measureText(s.label).width, 10, s.number ? 9 : 7)
    if (at) haloText(ctx, s.label, at.x, at.y, INK)
  }

  // Nomi dei paesi, i più importanti prima
  const order = { island: 0, city: 1, town: 2, village: 3 }
  const used = new Set(stops.map((s) => s.label))
  let count = 0
  for (const p of places.sort((a, b) => order[a.kind] - order[b.kind] || a.rank - b.rank)) {
    if (count >= 14) break
    if (used.has(p.name)) continue
    const [x, y] = view.xy(p.lat, p.lon)
    if (x < 0 || y < 0 || x > w || y > h) continue
    used.add(p.name)
    ctx.font = `italic ${p.kind === 'village' ? 7.5 : 9}px ${SERIF}`
    const at = labels.place(x, y, ctx.measureText(p.name).width, 9, p.kind === 'island' ? 1 : 3)
    if (!at) continue
    haloText(ctx, p.name, at.x, at.y, '#5f5645', 'rgba(250,246,236,0.8)', 2)
    count++
  }

  scaleBar(ctx, view)
  north(ctx, view)
  ctx.restore()
  if (frame) {
    ctx.lineWidth = 0.8
    ctx.strokeStyle = INK
    ctx.strokeRect(0, 0, w, h)
  }
  return !!sea
}
