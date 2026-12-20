/*
 * Radar pioggia RainViewer: le immagini delle ultime due ore, ogni dieci
 * minuti. La loro previsione non esiste più (dal 2026), quindi il movimento si
 * misura qui: si confrontano le immagini di un'ora fa, mezz'ora fa e adesso, e
 * si trova lo spostamento che le sovrappone meglio. Zona per zona, perché sul
 * mare le celle corrono e contro i monti la pioggia sta ferma, e solo se lo
 * spostamento fa meglio del lasciarla dov'è.
 *
 * Prova del 19/12/2026 su sei zone d'Europa, somiglianza con l'immagine vera
 * (0–1) a 30 e 60 minuti: tutto fermo 0,35; un movimento solo per tutti 0,40;
 * zona per zona 0,42 (Spagna, con celle in corsa: da 0,34 a 0,64).
 */

const INDEX = 'https://api.rainviewer.com/public/weather-maps.json'
const TILE = 256
export const CELL = 4 // pixel del radar per cella del confronto (~3,5 km da noi)
const MAX_KMH = 126
const WINDOW = 64 // celle: finestre di ~220 km, una ogni mezza finestra
const MIN_WET = 60 // celle bagnate sotto cui non c'è niente da seguire
const MIN_MATCH = 0.2
const MIN_GAIN = 0.03 // quanto deve far meglio del restare fermo

/** Immagini disponibili, dalla più vecchia: [{ t, url(z, x, y) }] */
export async function radarFrames() {
  const r = await fetch(INDEX)
  if (!r.ok) throw new Error(`RainViewer ${r.status}`)
  const d = await r.json()
  return (d?.radar?.past || []).map((f) => ({ t: f.time * 1000, url: (z, x, y) => `${d.host}${f.path}/${TILE}/${z}/${x}/${y}/2/1_1.png` }))
}

const loadImage = (url) =>
  new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous' // i pixel si leggono
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })

/** Un'immagine del radar sulla zona { z, x0, y0, nx, ny } (tasselli): canvas, o null se non arriva */
export async function radarMosaic(frame, region) {
  const { z, x0, y0, nx, ny } = region
  const n = 2 ** z
  const canvas = document.createElement('canvas')
  canvas.width = nx * TILE
  canvas.height = ny * TILE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const jobs = []
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const y = y0 + j
      if (y < 0 || y >= n) continue
      jobs.push(loadImage(frame.url(z, (((x0 + i) % n) + n) % n, y)).then((img) => img && (ctx.drawImage(img, i * TILE, j * TILE), true)))
    }
  }
  const ok = (await Promise.all(jobs)).filter(Boolean).length
  return ok >= jobs.length * 0.75 ? canvas : null
}

// Colori RainViewer "Universal Blue" → mm/ora circa (dBZ con Marshall-Palmer), neve compresa
const COLORS = [
  [206, 192, 135, 0.1], [219, 207, 180, 0.1], [136, 221, 238, 0.3], [0, 163, 224, 0.7], [0, 119, 170, 1.4], [0, 85, 136, 2.8],
  [0, 68, 102, 4], [255, 238, 0, 6], [255, 197, 0, 8], [255, 170, 0, 12], [255, 119, 0, 17], [255, 68, 0, 25], [238, 0, 0, 40], [153, 0, 0, 60],
  [255, 170, 255, 80], [223, 255, 255, 0.3], [191, 223, 255, 0.6], [159, 191, 255, 1.2], [127, 159, 255, 2.5], [95, 127, 255, 5],
]
export function rateOf(r, g, b, a) {
  if (a < 40) return 0
  let best = 0
  let bd = Infinity
  for (const c of COLORS) {
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2
    if (d < bd) {
      bd = d
      best = c[3]
    }
  }
  return best
}

// Mosaico → griglia di celle: quanto piove, in scala che non fa vincere un solo rovescio
export function rainGrid(canvas) {
  const w = Math.floor(canvas.width / CELL)
  const h = Math.floor(canvas.height / CELL)
  const px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
  const v = new Float32Array(w * h)
  let wet = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      // quattro pixel per cella bastano
      for (const [dx, dy] of [[1, 1], [3, 1], [1, 3], [3, 3]]) {
        const i = ((y * CELL + dy) * canvas.width + x * CELL + dx) * 4
        const mm = rateOf(px[i], px[i + 1], px[i + 2], px[i + 3])
        if (mm >= 0.3) s += Math.log(1 + mm * 3)
      }
      v[y * w + x] = s / 4
      if (s > 0) wet++
    }
  }
  return { w, h, v, wet }
}

// Somiglianza (0–1) tra a spostata di (dx, dy) celle e b, nella finestra
function match(a, b, dx, dy, x0, y0, win) {
  let ab = 0
  let aa = 0
  let bb = 0
  const { w, h } = a
  const yEnd = Math.min(h, y0 + win, h + dy)
  const xEnd = Math.min(w, x0 + win, w + dx)
  for (let y = Math.max(0, y0, dy); y < yEnd; y++) {
    for (let x = Math.max(0, x0, dx); x < xEnd; x++) {
      const p = a.v[(y - dy) * w + x - dx]
      const q = b.v[y * w + x]
      if (p === 0 && q === 0) continue
      ab += p * q
      aa += p * p
      bb += q * q
    }
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}

const wetCells = (g, x0, y0, win) => {
  let n = 0
  for (let y = y0; y < Math.min(g.h, y0 + win); y++) for (let x = x0; x < Math.min(g.w, x0 + win); x++) if (g.v[y * g.w + x] > 0) n++
  return n
}
const starts = (size, win) => {
  const out = []
  for (let i = 0; i + win < size; i += win / 2) out.push(i)
  return [...out, Math.max(0, size - win)]
}

/**
 * Movimento della pioggia nella zona: { at(x, y) → { vx, vy (pixel del mosaico
 * all'ora, est e sud), quality (0–1) }, quality } o null se non c'è pioggia da
 * seguire. grids: [{ t, grid }] a distanze uguali, dalla più vecchia. Tra una
 * finestra e l'altra respira: sull'iPad la carta non si ferma.
 */
export async function rainMotion(grids, kmPerPx, alive = () => true, win = WINDOW) {
  const pairs = []
  for (let i = 1; i < grids.length; i++) pairs.push([grids[i - 1].grid, grids[i].grid])
  if (!pairs.length) return null
  const hours = (grids[grids.length - 1].t - grids[0].t) / pairs.length / 3600000
  const lim = Math.max(3, Math.ceil((MAX_KMH * hours) / (CELL * kmPerPx)))
  const now = grids[grids.length - 1].grid
  const nodes = []
  const minWet = MIN_WET * (win / WINDOW) ** 2
  let breath = performance.now()
  for (const y0 of starts(now.h, win)) {
    for (const x0 of starts(now.w, win)) {
      const wet = wetCells(now, x0, y0, win)
      if (wet < minWet) continue
      const score = (dx, dy) => pairs.reduce((sum, [a, b]) => sum + match(a, b, dx, dy, x0, y0, win), 0) / pairs.length
      const still = score(0, 0)
      let best = { dx: 0, dy: 0, s: still }
      const look = (dx, dy) => {
        const s = score(dx, dy)
        if (s > best.s) best = { dx, dy, s }
      }
      for (let dy = -lim; dy <= lim; dy += 2) for (let dx = -lim; dx <= lim; dx += 2) if (dx * dx + dy * dy <= lim * lim) look(dx, dy)
      const c = best
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) look(c.dx + dx, c.dy + dy)
      if (performance.now() - breath > 10) {
        await new Promise((r) => setTimeout(r, 0))
        if (!alive()) return null
        breath = performance.now()
      }
      if (best.s < MIN_MATCH) continue
      const moves = best.s - still >= MIN_GAIN
      nodes.push({ x: (x0 + win / 2) * CELL, y: (y0 + win / 2) * CELL, vx: moves ? (best.dx * CELL) / hours : 0, vy: moves ? (best.dy * CELL) / hours : 0, q: best.s, wet })
    }
  }
  if (!nodes.length) return null
  const r2 = ((win / 2) * CELL) ** 2
  const at = (x, y) => {
    let w = 0
    let vx = 0
    let vy = 0
    let q = 0
    for (const n of nodes) {
      const k = n.q * Math.exp(-((n.x - x) ** 2 + (n.y - y) ** 2) / r2)
      w += k
      vx += k * n.vx
      vy += k * n.vy
      q += k * n.q
    }
    return w > 1e-9 ? { vx: vx / w, vy: vy / w, quality: q / w } : { vx: 0, vy: 0, quality: 0 }
  }
  const wet = nodes.reduce((sum, n) => sum + n.wet, 0)
  return { at, quality: nodes.reduce((sum, n) => sum + n.q * n.wet, 0) / wet }
}

const BLOCK = 16
// Movimento di ogni riquadro, calcolato una volta sola: in PLAY si ridisegna
// di continuo e il movimento non cambia
function blocksOf(motion, width, height) {
  const key = `${width}x${height}`
  if (motion.blocks?.key === key) return motion.blocks.list
  const list = []
  for (let y = 0; y < height; y += BLOCK) {
    for (let x = 0; x < width; x += BLOCK) {
      const m = motion.at(x + BLOCK / 2, y + BLOCK / 2)
      list.push(x, y, m.vx, m.vy)
    }
  }
  motion.blocks = { key, list }
  return list
}

/** Disegna l'immagine portata avanti di `hours`, ogni riquadro col suo movimento */
export function drawAhead(ctx, img, motion, hours) {
  const b = blocksOf(motion, img.width, img.height)
  for (let i = 0; i < b.length; i += 4) {
    const x = b[i]
    const y = b[i + 1]
    const sx = Math.round(x - b[i + 2] * hours)
    const sy = Math.round(y - b[i + 3] * hours)
    // Solo la parte che sta nell'immagine: Safari non taglia da solo allo stesso modo
    const cx = Math.max(0, -sx)
    const cy = Math.max(0, -sy)
    const w = Math.min(BLOCK, img.width - sx) - cx
    const h = Math.min(BLOCK, img.height - sy) - cy
    if (w > 0 && h > 0) ctx.drawImage(img, sx + cx, sy + cy, w, h, x + cx, y + cy, w, h)
  }
}
