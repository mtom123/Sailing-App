import L from 'leaflet'
import { cardinal } from './geo.js'
import { MODEL_WET_MM, drawModel, fieldAt, hoursAt, modelBox, modelHour, modelHourAbsent, modelHourReady, morph, prepareMotion, sameGrid, savedHours, trimSavedHours } from './rainModel.js'
import { radarMosaic, rainMotion } from './rainJobs.js'
import { RATE_PX, drawAhead, radarFrames } from './rainRadar.js'

/*
 * La pioggia sulla carta all'ora del cursore del tempo:
 * - fino ad adesso, l'immagine del radar di quell'ora;
 * - per la prima ora l'ultima immagine portata avanti col movimento misurato
 *   (rainRadar.js);
 * - poi il modello (rainModel.js), fino a tre giorni. Il passaggio è breve:
 *   due immagini diverse mezze trasparenti fanno solo nebbia.
 * Dove la pioggia è poco prevedibile il radar cede il posto al modello prima.
 * Tutto su un canvas solo, agganciato a una zona più larga della vista.
 *
 * Il disegno non aspetta mai: usa quello che c'è e, se manca qualcosa, lo
 * chiede e ridisegna quando arriva. (Prima ogni passo del cursore annullava il
 * disegno precedente: a 12 ore al secondo non ne finiva uno.) Le ore si
 * scaricano in anticipo; dove una manca vale intanto la più vicina entro due
 * ore, e se non c'è nemmeno quella il PLAY aspetta (`waiting`). Lo
 * scaricamento insegue il cursore: prima una ora ogni tre da lì in avanti.
 */

const TILE = 256
const PAD_KM = 200 // attorno alla vista: da lì arriva la pioggia della prossima ora
const KEEP_KM = 90 // finché la vista resta così dentro la zona, non si rifà
const MAX_TILES = 30
const MODEL_PX = 160 // pixel del modello per tassello: più fitto delle maglie, per bordi netti
const PLAY_PX = 96 // in PLAY, dove conta la scioltezza
const REFRESH_MS = 5 * 60000
const MIN = 60000
const HOUR = 3600000
// Minuti dall'ultima immagine: fino a `full` solo radar, a `gone` solo modello.
// Meno le immagini passate si somigliano, prima il radar cede il posto
const fadeFor = (q) => (q >= 0.6 ? { full: 75, gone: 90 } : q >= 0.35 ? { full: 45, gone: 60 } : { full: 20, gone: 35 })
const WET_MM = 0.3
const AHEAD_H = 12 // quanto avanti si cerca la pioggia sul punto
const LONG_H = 73 // scala a tre giorni
const PARALLEL = 6 // il massimo che il browser apre verso lo stesso server

const lonOf = (x, n) => (x / n) * 360 - 180
const latOf = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI
const xOf = (lon, n) => ((lon + 180) / 360) * n
const yOf = (lat, n) => {
  const r = (lat * Math.PI) / 180
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
}

const CanvasOverlay = L.ImageOverlay.extend({
  _initImage() {
    const c = (this._image = L.DomUtil.create('canvas', 'leaflet-image-layer leaflet-zoom-animated'))
    c.style.pointerEvents = 'none'
    c.onselectstart = L.Util.falseFn
    c.onmousemove = L.Util.falseFn
  },
})

function regionFor(map) {
  const view = map.getBounds()
  const lat = view.getCenter().lat
  const pad = (km) => {
    const dLat = km / 111.2
    const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180))
    return { west: view.getWest() - dLon, east: view.getEast() + dLon, south: Math.max(-80, view.getSouth() - dLat), north: Math.min(80, view.getNorth() + dLat) }
  }
  const b = pad(PAD_KM)
  for (let z = Math.max(3, Math.min(7, Math.round(map.getZoom()))); z >= 3; z--) {
    const n = 2 ** z
    const x0 = Math.floor(xOf(b.west, n))
    const y0 = Math.max(0, Math.floor(yOf(b.north, n)))
    const nx = Math.floor(xOf(b.east, n)) - x0 + 1
    const ny = Math.min(n - 1, Math.floor(yOf(b.south, n))) - y0 + 1
    if (nx * ny > MAX_TILES && z > 3) continue
    const kmPerPx = (40075 * Math.cos((lat * Math.PI) / 180)) / n / TILE
    return { z, n, x0, y0, nx, ny, kmPerPx, need: pad(KEEP_KM), west: lonOf(x0, n), east: lonOf(x0 + nx, n), north: latOf(y0, n), south: latOf(y0 + ny, n) }
  }
  return null
}
const inside = (need, r) => need.west >= r.west && need.east <= r.east && need.south >= r.south && need.north <= r.north

const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
const strength = (mm) => (mm >= 10 ? 'forte' : mm >= 2.5 ? 'moderata' : 'debole')

export class RainLayer {
  /** onInfo({ kind, waiting, motion, here }) a ogni cambio, per la barra del tempo */
  constructor(map, { onInfo }) {
    this.map = map
    this.onInfo = onInfo
    this.offsetH = 0
    this.playing = 0 // ore al secondo del PLAY, 0 da fermo
    this.long = false
    this.point = null
    this.frames = []
    this.mosaics = new Map() // istante → immagine (radarImage) | promessa
    this.region = null
    this.motion = null
    this.asked = new Set()
    this.dead = false
    if (!map.getPane('rainPane')) map.createPane('rainPane').style.zIndex = 380 // sopra carte e isobate, sotto le rotte
    this._move = () => this.place()
    map.on('moveend', this._move)
    this.timer = setInterval(() => document.visibilityState === 'visible' && this.refresh(), REFRESH_MS)
    this._visible = () => document.visibilityState === 'visible' && this.refresh()
    document.addEventListener('visibilitychange', this._visible)
    this.place()
    this.refresh()
  }

  remove() {
    this.dead = true
    clearInterval(this.timer)
    clearTimeout(this.retry)
    document.removeEventListener('visibilitychange', this._visible)
    this.map.off('moveend', this._move)
    this.overlay?.remove()
    for (const t of [...this.mosaics.keys()]) this.drop(t)
  }

  // Le immagini tengono memoria grafica: si liberano subito
  drop(t) {
    this.mosaics.get(t)?.img?.close?.()
    this.mosaics.delete(t)
  }

  setTime(offsetH) {
    if (offsetH === this.offsetH) return
    this.offsetH = offsetH
    this.draw()
  }

  /** Scala a tre giorni o di sei ore, e velocità del PLAY */
  setMode({ long, playing }) {
    const stopped = this.playing && !playing
    this.playing = playing
    this.long = long
    if (stopped) this.draw() // da fermo il passo torna fine
  }

  /** Dove si è (GPS) o null: allora vale il centro della carta */
  setPoint(point) {
    this.point = point
    this.describe()
  }

  async refresh() {
    if (this.refreshedAt && Date.now() - this.refreshedAt < MIN) return
    this.refreshedAt = Date.now()
    try {
      const frames = await radarFrames()
      if (this.dead || !frames.length) return
      this.frames = frames
      for (const t of [...this.mosaics.keys()]) if (t < frames[0].t) this.drop(t)
      this.radarFailed = false
    } catch {
      this.radarFailed = true // senza rete resta quello che c'è
    }
    if (!this.dead) this.measure()
  }

  // La zona segue la vista; cambiandola, immagini e modello si rifanno
  place() {
    const next = regionFor(this.map)
    if (!next) return
    const r = this.region
    if (r && Math.abs(r.z - next.z) <= 1 && inside(next.need, r) && (r.z >= next.z || r.z === 7)) return this.describe()
    this.region = next
    this.box = modelBox(next)
    for (const t of [...this.mosaics.keys()]) this.drop(t)
    this.motion = null
    this.painted = null
    this.asked = new Set()
    this.overlay?.remove()
    this.overlay = new CanvasOverlay('', [[next.south, next.west], [next.north, next.east]], { pane: 'rainPane', opacity: 0.7, interactive: false, attribution: '© RainViewer · Deutscher Wetterdienst' }).addTo(this.map)
    const c = this.overlay.getElement()
    c.width = next.nx * TILE
    c.height = next.ny * TILE
    this.measure()
  }

  async mosaic(frame) {
    const hit = this.mosaics.get(frame.t)
    if (hit) return hit
    const region = this.region
    const job = radarMosaic(frame, region).then((image) => {
      if (region !== this.region || this.dead) {
        image?.img.close?.()
        return null
      }
      if (image) this.mosaics.set(frame.t, image)
      else this.mosaics.delete(frame.t)
      return image
    })
    this.mosaics.set(frame.t, job)
    return job
  }
  ready(t) {
    const m = this.mosaics.get(t)
    return m?.img ? m : null
  }

  // Ultima immagine subito, poi quelle per il movimento e le prossime ore del modello
  async measure() {
    const { region, frames } = this
    if (!region) return
    const stale = () => this.dead || region !== this.region || frames !== this.frames
    const last = frames[frames.length - 1]
    if (last) {
      await this.mosaic(last)
      if (stale()) return
      this.draw()
      const ago = (m) => frames.reduce((a, b) => (Math.abs(b.t - (last.t - m * MIN)) < Math.abs(a.t - (last.t - m * MIN)) ? b : a))
      const three = [...new Set([ago(60), ago(30), last])]
      const images = await Promise.all(three.map((f) => this.mosaic(f)))
      if (stale()) return
      const grids = three.flatMap((f, i) => (images[i] ? [{ t: f.t, grid: images[i].grid }] : []))
      const motion = grids.length > 1 ? await rainMotion(grids, region.kmPerPx) : null
      if (stale()) return
      this.motion = motion
      this.describe()
      this.draw()
    }
    await this.preload()
  }

  // Le ore del modello in anticipo, le più vicine prima, e il movimento tra l'una e l'altra
  async preload() {
    const { region, box } = this
    if (!box) return
    const token = (this.preloading = {})
    const stale = () => this.dead || region !== this.region || token !== this.preloading
    const h0 = Math.floor(Date.now() / HOUR)
    const n = LONG_H + 2
    const all = Array.from({ length: n }, (_, k) => k)
    // Prima quelle già sul dispositivo
    await savedHours(box, all.map((k) => (h0 + k) * HOUR))
    if (stale()) return
    this.describe()
    this.draw()
    // Poi la rete, scegliendo ogni volta l'ora che serve di più a chi guarda
    const left = new Set(all)
    const got = []
    const jobs = []
    let done = 0
    this.progress = { done, total: n }
    const worker = async () => {
      while (left.size && !stale()) {
        const k = this.nextHour(left)
        left.delete(k)
        got[k] = await modelHour(box, (h0 + k) * HOUR)
        if (stale()) return
        // Il movimento si prepara appena ci sono due ore vicine
        for (const i of [k, k + 1]) if (got[i - 1] && got[i] && sameGrid(got[i - 1], got[i])) jobs.push(prepareMotion(got[i - 1], got[i]))
        this.progress = { done: ++done, total: n }
        if (done % 12 === 0) this.describe()
        this.arrived()
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, worker))
    if (stale()) return
    // Le ultime ore, se intanto è uscita una previsione che ci arriva
    for (const k of all) if (modelHourAbsent(box, (h0 + k) * HOUR)) left.add(k)
    done -= left.size
    await Promise.all(Array.from({ length: PARALLEL }, worker))
    if (stale()) return
    this.progress = null
    trimSavedHours()
    this.describe()
    this.draw()
    await Promise.all(jobs)
    if (!stale() && !this.playing) this.draw()
  }

  // Ore da adesso, la più utile prima. In PLAY una ogni tre davanti al cursore:
  // l'ora più vicina basta e il cursore non le raggiunge. Da fermi prima quelle
  // attorno al cursore. Sulla scala di sei ore il resto viene in coda
  nextHour(left) {
    const c = Math.max(0, Math.floor(this.offsetH))
    const rank = (k) => {
      if (!this.long) return k <= AHEAD_H + 1 ? 0 : k % 3 === 0 ? 1 : 2
      if (!this.playing && Math.abs(k - c - 0.5) < 2) return 0
      return k < c ? 3 : k % 3 === 0 ? 1 : 2
    }
    let best = null
    for (const k of left) if (best === null || rank(k) < rank(best) || (rank(k) === rank(best) && k < best)) best = k
    return best
  }

  // È arrivato qualcosa che il disegno aspettava
  arrived() {
    if (this.waiting) this.draw()
    if (this.waiting) this.send() // quante ne sono arrivate
  }

  // Quanto conta il radar a `t`: 1 solo lui, 0 solo il modello
  radarWeight(t) {
    const last = this.frames[this.frames.length - 1]
    if (!last || !this.ready(last.t)) return 0
    const f = fadeFor(this.motion?.quality ?? 0)
    const m = (t - last.t) / MIN
    return Math.max(0, Math.min(1, (f.gone - m) / (f.gone - f.full)))
  }

  draw() {
    const { region, overlay, frames } = this
    if (!region || !overlay || this.dead) return
    const t = Date.now() + this.offsetH * HOUR
    const last = frames[frames.length - 1]

    // Passato: l'immagine di quell'ora, o intanto la più vicina già pronta
    if (last && t <= last.t + 5 * MIN) {
      if (t < frames[0].t - 10 * MIN) return this.paint('prima', [], 'past', t)
      const near = (list) => list.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
      const want = near(frames)
      const have = frames.filter((f) => this.ready(f.t))
      if (!this.ready(want.t)) this.mosaic(want).then((c) => c && region === this.region && this.draw())
      if (!have.length) return
      const f = near(have)
      return this.paint(`radar ${f.t}`, [{ radar: this.ready(f.t), alpha: 1 }], 'radar', f.t)
    }

    const wr = this.radarWeight(t)
    const layers = []
    let key = ''
    if (wr > 0) {
      const h = (Math.round((t - last.t) / MIN / 5) * 5) / 60 // a passi di 5 minuti: in PLAY non si ridisegna a ogni fotogramma
      layers.push({ radar: this.ready(last.t), alpha: wr, hours: h })
      key = `${last.t}+${h} ${wr.toFixed(2)} ${this.motion ? 1 : 0} `
    }
    if (wr >= 1) return this.paint(key, layers, 'nowcast', t)

    // In PLAY veloce passi più lunghi: una dozzina di disegni al secondo basta
    const step = (this.playing >= 4 ? 20 : 10) * MIN
    const m = this.modelAt(Math.round(t / step) * step)
    if (m === undefined) {
      // Sta arrivando: resta il disegno di prima e il PLAY aspetta
      if (!this.waiting) this.tell(this.kind || 'loading', this.shownT ?? t, true)
      return undefined
    }
    if (m === null) {
      clearTimeout(this.retry)
      this.retry = setTimeout(() => this.draw(), 10000) // non arrivata: si riprova finché la si guarda
      const over = this.box && hoursAt(Math.round(t / step) * step).some((h) => modelHourAbsent(this.box, h.end))
      return this.paint(`${key}niente`, layers, wr >= 0.5 ? 'nowcast' : over ? 'beyond' : 'none', t)
    }
    layers.push({ img: m.canvas, alpha: 1 - wr })
    return this.paint(key + m.key, layers, wr >= 0.5 ? 'nowcast' : 'model', t, m.approx && !this.playing)
  }

  // Disegna solo se è cambiato qualcosa
  paint(key, layers, kind, t, waiting = false) {
    if (key !== this.painted) {
      this.painted = key
      const canvas = this.overlay.getElement()
      const ctx = canvas.getContext('2d')
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (const { img, radar, alpha, hours = 0 } of layers) {
        ctx.globalAlpha = alpha
        if (!radar) ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        else if (this.motion && hours > 0) drawAhead(ctx, radar, this.motion, hours)
        else ctx.drawImage(radar.img, 0, 0)
      }
      ctx.globalAlpha = 1
    }
    this.tell(kind, t, waiting)
  }

  // Un solo avviso per cosa attesa, anche se il disegno la richiede cento volte
  once(what, start, done) {
    const key = what.end ?? what
    if (this.asked.has(key)) return
    const { region, asked } = this
    asked.add(key)
    start().then(() => {
      asked.delete(key)
      if (region === this.region && !this.dead) done()
    })
  }

  // L'ora arrivata più vicina a `t`, entro due ore; in PLAY tre, così se una di
  // quelle scaricate per prime tarda vale la seguente
  nearHour(t) {
    const end = Math.ceil(t / HOUR) * HOUR
    for (const d of this.playing ? [0, -1, 1, -2, 2, -3, 3] : [0, -1, 1, -2, 2]) {
      const field = modelHourReady(this.box, end + d * HOUR)
      if (field) return { end: end + d * HOUR, field, w: 1 }
    }
    return null
  }

  // Il modello a `t`: { canvas, key, approx }, undefined se sta arrivando, null se non c'è
  modelAt(t) {
    const { region, box } = this
    if (!box) return null
    let hours = hoursAt(t).map((h) => ({ ...h, field: modelHourReady(box, h.end) }))
    let approx = false // al suo posto l'ora più vicina
    if (hours.some((h) => !h.field)) {
      const coming = hours.filter((h) => h.field === undefined)
      // Durante lo scaricamento arrivano da sole: chiederle qui passava davanti alle altre
      if (!this.progress) for (const h of coming) this.once(h, () => modelHour(box, h.end), () => this.arrived())
      for (const h of hours) if (h.field === null) modelHour(box, h.end) // scaduto il tempo, riprova
      if (hours.some((h) => modelHourAbsent(box, h.end))) return null
      const near = this.nearHour(t)
      if (!near) return coming.length ? undefined : null
      hours = [near]
      approx = coming.length > 0
    }
    const runs = hours.map((h) => h.field.run).join()
    // Già disegnata: in PLAY si passa di qui a ogni fotogramma
    const px = this.playing ? PLAY_PX : MODEL_PX
    const done = this.modelCanvas?.region === region && this.modelCanvas.px === px ? this.modelCanvas : null
    if (done && done.key === `m${t} ${runs} ${px}`) return { ...done, approx }
    if (hours.length > 1 && !sameGrid(hours[0].field, hours[1].field)) hours = [hours[0].w >= hours[1].w ? hours[0] : hours[1]]
    let parts = morph(hours.map((h) => ({ field: h.field, w: h.w })))
    if (!parts) {
      // Movimento non ancora calcolato: l'ora più vicina, netta, e si rifà quando c'è
      const [a, b] = hours
      this.once(a.field, () => prepareMotion(a.field, b.field), () => !this.playing && this.draw())
      hours = [a.w >= b.w ? a : b]
      parts = [{ field: hours[0].field, w: 1 }]
    }
    const key = hours.length > 1 ? `m${t} ${runs} ${px}` : `h${hours[0].end} ${hours[0].field.run} ${px}`
    if (done?.key === key) return { ...done, approx }
    // Sempre lo stesso foglio: uno nuovo a ogni passo riempiva la memoria dell'iPad
    const canvas = this.modelCanvas?.canvas || document.createElement('canvas')
    if (!done) {
      canvas.width = region.nx * px
      canvas.height = region.ny * px
      this.lons = Float64Array.from({ length: canvas.width }, (_, x) => lonOf(region.x0 + (x + 0.5) / px, region.n))
      this.lats = Float64Array.from({ length: canvas.height }, (_, y) => latOf(region.y0 + (y + 0.5) / px, region.n))
    }
    drawModel(canvas, parts, this.lats, this.lons)
    this.modelCanvas = { key, canvas, region, px }
    return { key, canvas, approx }
  }

  tell(kind, t, waiting = false) {
    this.kind = kind
    this.shownT = t
    this.waiting = waiting
    this.send()
  }

  // Alla barra solo quando cambia qualcosa: in PLAY passa di qui a ogni fotogramma
  send() {
    const info = { kind: this.kind || 'loading', waiting: !!this.waiting, progress: this.waiting ? this.progress ?? null : null, motion: this.motionText ?? null, here: this.hereInfo ?? null }
    const key = JSON.stringify(info)
    if (key === this.sent) return
    this.sent = key
    this.onInfo(info)
  }

  // mm/ora sul punto col radar portato avanti: il massimo entro ~2 km
  radarAt(p, t) {
    const last = this.frames[this.frames.length - 1]
    const image = last && this.ready(last.t)
    if (!image) return null
    const h = Math.max(0, (t - last.t) / HOUR)
    const r = this.region
    const px = (xOf(p.lon, r.n) - r.x0) * TILE
    const py = (yOf(p.lat, r.n) - r.y0) * TILE
    const v = this.motion?.at(px, py) || { vx: 0, vy: 0 }
    const x = Math.round(px - v.vx * h)
    const y = Math.round(py - v.vy * h)
    const k = Math.max(1, Math.round(2 / r.kmPerPx))
    if (x < k || y < k || x >= image.width - k || y >= image.height - k) return null
    const w = Math.ceil(image.width / RATE_PX)
    const cell = (a) => Math.floor(a / RATE_PX)
    let mm = 0
    for (let j = cell(y - k); j <= cell(y + k); j++) for (let i = cell(x - k); i <= cell(x + k); i++) mm = Math.max(mm, image.rates[j * w + i])
    return mm
  }

  here() {
    const c = this.map.getCenter()
    return this.point || { lat: c.lat, lon: c.lng }
  }

  // Quando piove sul punto: { text, wet } o null se non si sa ancora
  forecastHere(fields) {
    const p = this.here()
    const now = Date.now()
    const steps = []
    for (let t = now; t <= now + AHEAD_H * HOUR; t += 10 * MIN) {
      const wr = this.radarWeight(t)
      const r = wr > 0 ? this.radarAt(p, t) : null
      if (r != null && wr >= 0.5) steps.push({ t, mm: r, radar: true })
      else {
        const hours = hoursAt(t)
        if (hours.some((h) => !fields.get(h.end))) break
        steps.push({ t, mm: hours.reduce((s, h) => s + h.w * fieldAt(fields.get(h.end), p.lat, p.lon), 0) })
      }
    }
    // Meno di un'ora di dati (stanno arrivando) non dice ancora niente
    if (!steps.length || steps[steps.length - 1].t < now + HOUR) return null
    const where = this.point ? 'dove sei' : 'al centro carta'
    const wet = (s) => s.mm >= (s.radar ? WET_MM : MODEL_WET_MM) // come si vede sulla carta
    const about = (s) => (s.radar ? `verso le ${hhmm(Math.round(s.t / (5 * MIN)) * 5 * MIN)}` : `attorno alle ${new Date(s.t + 30 * MIN).getHours()}`)
    const first = steps.findIndex(wet)
    if (first < 0) return { wet: false, text: `Niente pioggia ${where} fino alle ${hhmm(Math.floor(steps[steps.length - 1].t / HOUR) * HOUR)}` }
    const dry = steps.findIndex((s, i) => i > first && !wet(s) && !(steps[i + 1] && wet(steps[i + 1])))
    const shower = steps.slice(first, dry < 0 ? undefined : dry)
    const how = strength(Math.max(...shower.map((s) => s.mm)))
    if (first === 0) return { wet: true, text: `Pioggia ${how} ${where}${dry < 0 ? '' : `, smette ${about(steps[dry])}`}` }
    return { wet: true, text: `Pioggia ${how} ${where} ${about(steps[first])}` }
  }

  describe() {
    if (this.dead) return
    let motion = null
    if (this.motion && this.region) {
      const r = this.region
      const c = this.here()
      const v = this.motion.at((xOf(c.lon, r.n) - r.x0) * TILE, (yOf(c.lat, r.n) - r.y0) * TILE)
      const kn = (Math.hypot(v.vx, v.vy) * r.kmPerPx) / 1.852
      if (v.quality > 0) motion = kn >= 4 ? `Qui va verso ${cardinal((Math.atan2(v.vx, -v.vy) * 180) / Math.PI)} a ${Math.round(kn)} kn` : 'Qui è quasi ferma'
    }
    this.motionText = motion
    // Solo le ore già arrivate: qui non si scarica e non si aspetta
    const fields = new Map()
    const h0 = Math.floor(Date.now() / HOUR)
    for (let h = 0; this.box && h <= AHEAD_H + 1; h++) fields.set((h0 + h) * HOUR, modelHourReady(this.box, (h0 + h) * HOUR))
    this.hereInfo = this.region ? this.forecastHere(fields) : null
    this.send()
  }
}
