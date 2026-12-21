/*
 * Il libro della crociera: pagine A4 disegnate su un foglio, le stesse per
 * l'anteprima e per il PDF. Misure in punti (595 × 842), poi si scala.
 * Copertina, introduzione, la rotta con l'elenco delle tappe, e per ogni
 * navigazione una pagina (carta, orari, vento, note) seguita dalle sue foto.
 */
import { cleanSegments } from './trackFilter.js'
import { cardinal } from './geo.js'
import { getPhoto } from './markStore.js'
import { getTrack } from './trackStore.js'
import { fmtDuration } from './trackStats.js'
import { airText, tripTitle, weatherText } from './diary.js'
import { cruiseDates, cruiseName, cruiseTotals, cruiseTrips, dayOf, engineHours, sightingsText, sortPhotos } from './cruise.js'
import { ACCENT, INK, SANS, SERIF, drawCruiseMap, fitView, windArrow } from './cruiseMap.js'
import { pagesToPdf } from './pdfPages.js'

const W = 595
const H = 842
const M = 40 // margine
const IN = W - 2 * M
const BOTTOM = H - 52
const PAPER = '#fcfaf5'
const SOFT = '#6d7c86'
const RULE = '#d9d2c3'
const PRINT_PX = 1654 // 200 punti per pollice
const JPEG = 0.88
const CAPTION = { font: `italic 10px ${SERIF}`, line: 12.5, max: 3 }
const BODY = { font: `12.5px ${SERIF}`, line: 18 }

const comma = (v, d = 1) => v.toFixed(d).replace('.', ',')
const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
const fmtDay = (ms, o) => new Date(ms).toLocaleDateString('it-IT', o)
const upper = (s) => s.toLocaleUpperCase('it-IT')

let ruler = null // per misurare i testi prima di disegnare
const measure = () => (ruler ??= document.createElement('canvas').getContext('2d'))

function wrap(text, font, width) {
  const ctx = measure()
  ctx.font = font
  const out = []
  for (const para of String(text).split(/\n/)) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && ctx.measureText(next).width > width) {
        out.push(line)
        line = word
      } else line = next
    }
    out.push(line)
  }
  return out
}

// Scritta con le lettere distanziate (letterSpacing manca nei Safari più vecchi)
function tracked(ctx, text, x, y, gap, align = 'left') {
  const chars = [...text]
  const width = chars.reduce((a, c) => a + ctx.measureText(c).width + gap, -gap)
  let at = align === 'center' ? x - width / 2 : x
  for (const c of chars) {
    ctx.fillText(c, at, y)
    at += ctx.measureText(c).width + gap
  }
}

function lines(ctx, list, x, y, { font, line }, color = INK) {
  ctx.font = font
  ctx.fillStyle = color
  list.forEach((t, i) => ctx.fillText(t, x, y + i * line))
}

const rule = (ctx, x0, x1, y, color = RULE, w = 0.8) => {
  ctx.strokeStyle = color
  ctx.lineWidth = w
  ctx.beginPath()
  ctx.moveTo(x0, y)
  ctx.lineTo(x1, y)
  ctx.stroke()
}

async function photoImage(id) {
  const rec = await getPhoto(id).catch(() => null)
  if (!rec) return null
  const url = URL.createObjectURL(rec.blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

// Foto che riempie il riquadro, tagliata al centro
async function drawPhoto(ctx, id, x, y, w, h) {
  const img = await photoImage(id)
  if (!img) {
    ctx.fillStyle = '#e8e2d5'
    ctx.fillRect(x, y, w, h)
    return false
  }
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight)
  const sw = w / k
  const sh = h / k
  ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h)
  img.src = '' // libera subito la foto aperta
  return true
}

const endsOf = (t) => {
  const pts = t.segments.flat()
  return [pts[0], pts[pts.length - 1]]
}
const allPoints = (trips) => trips.flatMap((t) => t.segments.flat())

// Dove segnare le foto sulla carta: la loro posizione, o dove era la barca
function photoPoints(trip, view) {
  const pts = trip.segments.flat()
  return (trip.diary?.photos || []).flatMap((p) => {
    let at = p.lat != null ? [p.lat, p.lon] : null
    if (!at && p.at >= trip.start && p.at <= trip.end) {
      const near = pts.reduce((a, b) => (Math.abs(b[2] - p.at) < Math.abs(a[2] - p.at) ? b : a))
      at = [near[0], near[1]]
    }
    if (!at) return []
    const [x, y] = view.xy(...at)
    return x > 4 && y > 4 && x < view.w - 4 && y < view.h - 4 ? [at] : []
  })
}

// La carta; se manca la costa (senza rete) lo segna sul libro, per dirlo
async function coastOr(book, ctx, view, options) {
  if (!(await drawCruiseMap(ctx, view, options))) book.noCoast = true
}

// ---------------------------------------------------------------- pagine

function coverPage(cruise, trips, boatName, cover) {
  const name = cruiseName(cruise)
  const titleFont = (s) => `${s}px ${SERIF}`
  let size = 46
  while (size > 26 && wrap(name, titleFont(size), IN).length > 2) size -= 2
  const title = wrap(name, titleFont(size), IN)
  const dates = cruise.title ? cruiseDates(cruise) : ''
  return async function draw(ctx, density) {
    const dark = !!cover
    if (cover) {
      await drawPhoto(ctx, cover, 0, 0, W, H)
      const g = ctx.createLinearGradient(0, H * 0.45, 0, H)
      g.addColorStop(0, 'rgba(8,20,30,0)')
      g.addColorStop(0.55, 'rgba(8,20,30,0.55)')
      g.addColorStop(1, 'rgba(8,20,30,0.82)')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, W, H)
    } else if (trips.length) {
      const h = 560
      await coastOr(this, ctx, fitView(allPoints(trips), W, h, { pad: 60 }), { density, tracks: trips.map((t) => t.segments), frame: false })
    }
    const color = dark ? '#fff' : INK
    let y = H - 92 - (title.length - 1) * size * 1.08 - (dates ? 24 : 0)
    ctx.fillStyle = dark ? '#fff' : ACCENT
    ctx.font = `600 9px ${SANS}`
    tracked(ctx, 'DIARIO DI BORDO', M, y - size - 4, 2.4)
    ctx.fillStyle = color
    ctx.font = titleFont(size)
    title.forEach((t, i) => ctx.fillText(t, M, y + i * size * 1.08))
    y += (title.length - 1) * size * 1.08
    if (dates) {
      ctx.font = `italic 17px ${SERIF}`
      ctx.fillText(dates, M, (y += 28))
    }
    rule(ctx, M, M + 46, y + 18, dark ? 'rgba(255,255,255,0.8)' : ACCENT, 1.4)
    if (boatName) {
      ctx.font = `500 10px ${SANS}`
      ctx.fillStyle = color
      tracked(ctx, upper(`A bordo di ${boatName}`), M, y + 38, 1.6)
    }
  }
}

function introPages(cruise) {
  if (!cruise.intro?.trim()) return []
  const style = { font: `14.5px ${SERIF}`, line: 22 }
  const all = wrap(cruise.intro.trim(), style.font, IN - 60)
  const pages = []
  const room = 27
  for (let i = 0; i < all.length; i += room) {
    const part = all.slice(i, i + room)
    const first = i === 0
    pages.push(async (ctx) => {
      const y = part.length < 18 && first ? 250 : 120
      if (first) {
        ctx.fillStyle = INK
        ctx.font = `28px ${SERIF}`
        ctx.fillText(clip(ctx, cruiseName(cruise), IN - 60), M + 30, y - 44)
        rule(ctx, M + 30, M + 76, y - 28, ACCENT, 1.4)
      }
      lines(ctx, part, M + 30, y, style)
    })
  }
  return pages
}

// I posti toccati, numerati nell'ordine in cui si incontrano
function stopsOf(trips) {
  const stops = []
  const add = (name, p) => {
    if (!name || !p || stops.some((s) => s.label === name)) return
    stops.push({ label: name, lat: p[0], lon: p[1], number: stops.length + 1 })
  }
  for (const t of trips) {
    const [a, b] = endsOf(t)
    add(t.diary?.from, a)
    add(t.diary?.to, b)
  }
  return stops
}

function strip(ctx, cells, y) {
  const w = IN / cells.length
  cells.forEach(([label, value, unit], i) => {
    const x = M + i * w
    ctx.fillStyle = SOFT
    ctx.font = `500 6.8px ${SANS}`
    tracked(ctx, upper(label), x, y, 0.7)
    ctx.fillStyle = INK
    ctx.font = `19px ${SERIF}`
    ctx.fillText(value, x, y + 20)
    if (unit) {
      const at = x + ctx.measureText(value).width + 3
      ctx.font = `9px ${SANS}`
      ctx.fillStyle = SOFT
      ctx.fillText(unit, at, y + 20)
    }
  })
}

// I numeri della giornata in una griglia stretta, accanto alla carta
function grid(ctx, cells, x0, y0, w, perRow) {
  cells.forEach(([label, value, unit], i) => {
    const x = x0 + (i % perRow) * w
    const y = y0 + Math.floor(i / perRow) * 36
    ctx.fillStyle = SOFT
    ctx.font = `500 6.8px ${SANS}`
    tracked(ctx, upper(label), x, y, 0.7)
    ctx.fillStyle = INK
    ctx.font = `18px ${SERIF}`
    ctx.fillText(value, x, y + 19)
    if (unit) {
      const at = x + ctx.measureText(value).width + 3
      ctx.font = `8.5px ${SANS}`
      ctx.fillStyle = SOFT
      ctx.fillText(unit, at, y + 19)
    }
  })
}

const ROW = 19
function routePages(trips) {
  const tot = cruiseTotals(trips)
  const mapH = 350
  const cells = [
    ['Giorni in mare', String(tot.days)],
    ['Navigazioni', String(trips.length)],
    ['Miglia', comma(tot.nm, tot.nm < 100 ? 1 : 0), 'nm'],
    ['In moto', String(Math.round(tot.movingMs / 3600000)), 'ore'],
    ...(tot.engine ? [['Motore', comma(tot.engine), 'ore']] : []),
    ...(tot.maxWind != null ? [['Vento massimo', String(tot.maxWind), 'kn']] : []),
  ]
  const rows = (ctx, list, y, start) =>
    list.forEach((t, i) => {
      const at = y + i * ROW
      ctx.fillStyle = ACCENT
      ctx.font = `600 8px ${SANS}`
      ctx.fillText(String(start + i + 1), M, at)
      ctx.fillStyle = SOFT
      ctx.font = `8.5px ${SANS}`
      ctx.fillText(fmtDay(t.start, { weekday: 'short', day: 'numeric', month: 'short' }), M + 20, at)
      ctx.fillStyle = INK
      ctx.font = `12.5px ${SERIF}`
      ctx.fillText(clip(ctx, tripTitle(t), IN - 220), M + 92, at)
      ctx.textAlign = 'right'
      ctx.font = `9px ${SANS}`
      ctx.fillText(t.stats ? `${comma(t.stats.distanceNm)} nm` : '', W - M - 62, at)
      ctx.fillStyle = SOFT
      ctx.fillText(t.stats ? fmtDuration(t.stats.durationMs) : '', W - M, at)
      ctx.textAlign = 'left'
      rule(ctx, M, W - M, at + 6.5, RULE, 0.5)
    })
  const firstRoom = Math.floor((BOTTOM - 20 - 552) / ROW)
  const pages = [
    async function draw(ctx, density) {
      heading(ctx, 'La rotta', 78)
      ctx.save()
      ctx.translate(M, 100)
      await coastOr(this, ctx, fitView(allPoints(trips), IN, mapH, { pad: 40 }), { density, tracks: trips.map((t) => t.segments), stops: stopsOf(trips) })
      ctx.restore()
      strip(ctx, cells, 478)
      rule(ctx, M, W - M, 516)
      rows(ctx, trips.slice(0, firstRoom), 540, 0)
      ctx.font = `6.5px ${SANS}`
      ctx.fillStyle = SOFT
      ctx.fillText('Carta illustrativa, non per la navigazione. Costa e nomi © OpenStreetMap, OpenFreeMap. Fondali: Carta TIMONE (EMODnet e altri). Meteo: Open-Meteo.', M, BOTTOM + 4)
    },
  ]
  const room = Math.floor((BOTTOM - 110) / ROW)
  for (let i = firstRoom; i < trips.length; i += room) {
    pages.push(async (ctx) => {
      heading(ctx, 'La rotta', 78)
      rows(ctx, trips.slice(i, i + room), 116, i)
    })
  }
  return pages
}

function clip(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text
  let s = text
  while (s && ctx.measureText(`${s}…`).width > width) s = s.slice(0, -1)
  return `${s.trim()}…`
}

function heading(ctx, text, y, size = 28) {
  ctx.fillStyle = INK
  ctx.font = `${size}px ${SERIF}`
  ctx.fillText(text, M, y)
}

// Vento e mare ora per ora: la curva, le raffiche, le frecce e l'onda sotto
const CHART_H = 104
function windChart(ctx, log, y) {
  const x0 = M + 20
  const x1 = W - M - 4
  const top = y + 16
  const base = y + 62
  const t0 = log[0].t
  const t1 = log[log.length - 1].t
  const max = Math.max(10, Math.ceil(Math.max(...log.flatMap((s) => [s.wind ?? 0, s.gust ?? 0])) / 5) * 5)
  const X = (t) => x0 + ((t - t0) / Math.max(1, t1 - t0)) * (x1 - x0)
  const Y = (v) => base - (v / max) * (base - top)
  ctx.fillStyle = SOFT
  ctx.font = `500 6.8px ${SANS}`
  tracked(ctx, 'VENTO, NODI', M, y + 4, 0.7)
  ctx.font = `6.5px ${SANS}`
  ctx.textAlign = 'right'
  for (const v of [0, max / 2, max]) {
    rule(ctx, x0, x1, Y(v), RULE, 0.5)
    ctx.fillText(String(Math.round(v)), x0 - 4, Y(v) + 2.3)
  }
  ctx.textAlign = 'left'
  const line = (key) => {
    ctx.beginPath()
    let on = false
    for (const s of log) {
      if (s[key] == null) continue
      if (on) ctx.lineTo(X(s.t), Y(s[key]))
      else ctx.moveTo(X(s.t), Y(s[key]))
      on = true
    }
  }
  const wind = log.filter((s) => s.wind != null)
  if (wind.length) {
    line('wind')
    ctx.lineTo(X(wind[wind.length - 1].t), base)
    ctx.lineTo(X(wind[0].t), base)
    ctx.closePath()
    ctx.fillStyle = 'rgba(30,110,150,0.16)'
    ctx.fill()
    line('wind')
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#1e6e96'
    ctx.stroke()
    line('gust')
    ctx.setLineDash([2, 2.5])
    ctx.lineWidth = 0.9
    ctx.strokeStyle = ACCENT
    ctx.stroke()
    ctx.setLineDash([])
  }
  // Frecce, ore e onda dove c'è posto
  let last = -Infinity
  ctx.textAlign = 'center'
  for (const s of log) {
    const x = X(s.t)
    if (x - last < 32) continue
    last = x
    if (s.dir != null) windArrow(ctx, x, base + 11, s.dir, 13)
    ctx.fillStyle = SOFT
    ctx.font = `6.8px ${SANS}`
    ctx.fillText(hhmm(s.t), x, base + 29)
    if (s.wave != null) {
      ctx.fillStyle = INK
      ctx.fillText(`${comma(s.wave)} m`, x, base + 39)
    }
  }
  ctx.textAlign = 'left'
  ctx.fillStyle = SOFT
  ctx.font = `6.5px ${SANS}`
  ctx.textAlign = 'right'
  ctx.fillText(`linea: vento · tratteggio: raffiche${log.some((s) => s.wave != null) ? ' · metri: onda' : ''}`, x1, y + 4)
  ctx.textAlign = 'left'
}

// Se non ci sono note la giornata si racconta coi suoi dati
function plainStory(t) {
  const { from, to } = t.diary || {}
  const s = []
  const nm = t.stats ? `${comma(t.stats.distanceNm)} miglia` : ''
  if (from && to && from !== to) s.push(`Partenza da ${from} alle ${hhmm(t.start)}, arrivo a ${to} alle ${hhmm(t.end)}${nm ? ` dopo ${nm}` : ''}.`)
  else if (from) s.push(`Uscita da ${from}, dalle ${hhmm(t.start)} alle ${hhmm(t.end)}${nm ? `, ${nm}` : ''}.`)
  else s.push(`In mare dalle ${hhmm(t.start)} alle ${hhmm(t.end)}${nm ? `, ${nm}` : ''}.`)
  const log = (t.diary?.log || []).filter((x) => x.wind != null)
  if (log.length) {
    const top = log.reduce((a, b) => (b.wind > a.wind ? b : a))
    s.push(`Vento fino a ${top.wind} nodi${top.dir != null ? ` da ${cardinal(top.dir)}` : ''} attorno alle ${hhmm(top.t)}.`)
  }
  return s.join(' ')
}

const GAP = 9
/**
 * Foto in righe larghe quanto la pagina, scelte perché restino grandi: due
 * orizzontali o due verticali per riga, una sola se c'è posto, tre solo se
 * conviene davvero. Si prova ogni modo di andare a capo e di cambiare pagina
 * e si tiene quello che costa meno: righe basse e pagine mezze vuote pesano.
 * Ritorna le pagine: [[{ h, cells: [{ p, x, w, text }], full }]]; la prima è
 * la pagina della navigazione (first: spazio libero lì, anche zero).
 */
const ROW_MAX = 430 // una verticale da sola non diventa un manifesto
const ROW_MIN = 150
const ROW_GOOD = 300
const ROW_SHRUNK = 170 // più bassa di così va alla pagina dopo
const PAGE_COST = 260

function makeRow(list, cap = ROW_MAX) {
  const ar = (p) => (p.w && p.h ? p.w / p.h : 1.5)
  const h = Math.min(cap, ROW_MAX, (IN - GAP * (list.length - 1)) / list.reduce((a, q) => a + ar(q), 0))
  const widths = list.map((p) => ar(p) * h)
  const total = widths.reduce((a, b) => a + b, 0) + GAP * (list.length - 1)
  let x = M + (IN - total) / 2
  const cells = list.map((p, i) => {
    const cell = { p, x, w: widths[i], text: p.caption ? wrap(p.caption, CAPTION.font, widths[i]).slice(0, CAPTION.max) : [] }
    x += widths[i] + GAP
    return cell
  })
  const captions = Math.max(0, ...cells.map((c) => c.text.length))
  return { h, cells, full: h + (captions ? 6 + captions * CAPTION.line : 0) }
}

const rowPenalty = (h) => 1.5 * (Math.max(0, ROW_GOOD - h) / 10) ** 2

// Il modo migliore di mettere in righe queste foto in altezza room
function bestRows(list, room) {
  const best = [{ cost: 0, used: -14, rows: [] }]
  for (let j = 1; j <= list.length; j++) {
    best[j] = null
    for (let k = Math.max(0, j - 4); k < j; k++) {
      const prev = best[k]
      if (!prev) continue
      const part = list.slice(k, j)
      let row = makeRow(part)
      if (row.h < ROW_MIN && j - k > 1) continue
      const natural = row.h
      // Se non entra per poco, la riga si fa un po' più bassa
      const free = room - prev.used - 14
      if (row.full > free) row = makeRow(part, free - (row.full - row.h))
      if (row.full > free) row = makeRow(part, free - (row.full - row.h))
      if (row.full > free || row.h < Math.min(natural, ROW_SHRUNK)) continue
      const used = prev.used + 14 + row.full
      const cost = prev.cost + rowPenalty(row.h)
      if (!best[j] || cost < best[j].cost) best[j] = { cost, used, rows: [...prev.rows, row] }
    }
  }
  return best[list.length]
}

function layoutPhotos(photos, first) {
  const n = photos.length
  const room = BOTTOM - 48
  const MAX = 10 // foto per pagina da provare
  // f[i]: il costo di impaginare dalla foto i in poi su pagine di sole foto
  const f = new Array(n + 1).fill(null)
  f[n] = { cost: 0, pages: [] }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j <= Math.min(n, i + MAX); j++) {
      if (!f[j]) continue
      let b = bestRows(photos.slice(i, j), room)
      // Una foto sola che non entra (non dovrebbe): la si mette comunque
      if (!b && j === i + 1) b = { cost: 0, used: room, rows: [makeRow([photos[i]])] }
      if (!b) continue
      const cost = f[j].cost + PAGE_COST + b.cost + 1.5 * ((room - b.used) / 10)
      if (!f[i] || cost < f[i].cost) f[i] = { cost, pages: [b.rows, ...f[j].pages] }
    }
  }
  // Quante ne vanno nella pagina della navigazione
  let pick = { cost: f[0].cost + 3 * (Math.max(0, first) / 10), rows: [], j: 0 }
  if (first >= ROW_MIN) {
    for (let j = 1; j <= Math.min(n, MAX); j++) {
      const b = bestRows(photos.slice(0, j), first)
      if (!b) continue
      // Lo spazio lasciato vuoto nella pagina della navigazione pesa di più
      const cost = b.cost + f[j].cost + 3 * ((first - b.used) / 10)
      if (cost < pick.cost) pick = { cost, rows: b.rows, j }
    }
  }
  return [pick.rows, ...(pick.j === 0 ? f[0].pages : f[pick.j].pages)]
}

async function drawRows(ctx, rows, y) {
  for (const row of rows) {
    for (const c of row.cells) {
      await drawPhoto(ctx, c.p.id, c.x, y, c.w, row.h)
      lines(ctx, c.text, c.x, y + row.h + 13, CAPTION, SOFT)
    }
    y += row.full + 14
  }
}

function tripPages(t, dayNumber, marks) {
  const d = t.diary || {}
  const log = (d.log || []).filter((s) => s.wind != null || s.wave != null)
  let size = 28
  while (size > 18 && wrap(tripTitle(t), `${size}px ${SERIF}`, IN).length > 1) size -= 1
  const title = wrap(tripTitle(t), `${size}px ${SERIF}`, IN).slice(0, 2)
  const eng = engineHours(d)
  const cells = [
    ['Partenza', hhmm(t.start)],
    ['Arrivo', hhmm(t.end ?? t.start)],
    // Una traccia senza miglia (registro importato senza punti) non mostra gli zeri
    ...(t.stats?.distanceNm >= 0.05
      ? [
          ['Miglia', comma(t.stats.distanceNm)],
          ['Media', comma(t.stats.avgKn), 'kn'],
          ['Massima', comma(t.stats.maxKn), 'kn'],
        ]
      : []),
    // Con l'andatura registrata: anche le ore a vela
    ...(d.modeMs?.vela >= 360000 ? [['Vela', comma(d.modeMs.vela / 3600000), 'ore']] : []),
    ...(eng ? [['Motore', comma(eng), 'ore']] : []),
  ]
  const facts = [['Equipaggio', d.crew], ['Incontri', sightingsText(t, marks)], ['Meteo', log.length < 3 ? weatherText(log) : ''], ['Cielo', airText(log)]].filter(([, v]) => v)
  const photos = sortPhotos(d.photos)
  const notes = wrap(d.notes?.trim() || plainStory(t), BODY.font, IN)

  // In alto la carta piccola a destra, a sinistra i numeri e le note brevi
  const top = 92 + (title.length - 1) * size * 1.1
  const mapW = 250
  const mapH = 188
  const mapX = W - M - mapW
  const colW = IN - mapW - 20
  const perRow = 3
  const cellW = colW / perRow
  const gridH = Math.ceil(cells.length / perRow) * 36
  const factLines = facts.map(([k, v]) => [k, wrap(v, `10.5px ${SERIF}`, colW - 62).slice(0, 4)])
  const factsY = top + gridH + 8
  const factsH = factLines.reduce((a, [, l]) => a + l.length * 13.5 + 5, 0)
  let y = top + Math.max(mapH, gridH + 8 + factsH) + 22
  const chartY = log.length >= 3 ? y : null
  if (chartY) y += CHART_H + 8
  const notesY = y + 10
  const fit = Math.max(0, Math.floor((BOTTOM - notesY) / BODY.line) + 1)
  const here = notes.slice(0, fit)
  const rest = notes.slice(fit)
  const after = notesY + (here.length - 1) * BODY.line + 20
  const [inPage, ...more] = layoutPhotos(photos, rest.length ? 0 : BOTTOM - after)

  const pages = [
    async function draw(ctx, density) {
      ctx.fillStyle = ACCENT
      ctx.font = `600 8px ${SANS}`
      tracked(ctx, upper(`Giorno ${dayNumber} · ${fmtDay(t.start, { weekday: 'long', day: 'numeric', month: 'long' })}`), M, 50, 1.5)
      ctx.fillStyle = INK
      ctx.font = `${size}px ${SERIF}`
      title.forEach((s, i) => ctx.fillText(s, M, 78 + i * size * 1.1))
      const view = fitView(allPoints([t]), mapW, mapH)
      const [a, b] = endsOf(t)
      const round = d.from && d.from === d.to
      ctx.save()
      ctx.translate(mapX, top)
      await coastOr(this, ctx, view, {
        density,
        tracks: [t.segments],
        winds: log,
        photos: photoPoints(t, view),
        stops: [{ lat: a[0], lon: a[1], label: d.from || 'Partenza' }, ...(round ? [] : [{ lat: b[0], lon: b[1], label: d.to || 'Arrivo' }])],
      })
      ctx.restore()
      grid(ctx, cells, M, top + 6, cellW, perRow)
      let fy = factsY + 8
      for (const [k, list] of factLines) {
        ctx.fillStyle = SOFT
        ctx.font = `500 6.8px ${SANS}`
        tracked(ctx, upper(k), M, fy, 0.7)
        lines(ctx, list, M + 62, fy + 1, { font: `10.5px ${SERIF}`, line: 13.5 })
        fy += list.length * 13.5 + 5
      }
      if (chartY) windChart(ctx, log, chartY)
      lines(ctx, here, M, notesY, BODY)
      await drawRows(ctx, inPage, after)
    },
  ]
  const room = Math.floor((BOTTOM - 70) / BODY.line)
  for (let i = 0; i < rest.length; i += room) pages.push(async (ctx) => lines(ctx, rest.slice(i, i + room), M, 70, BODY))
  for (const rows of more) {
    const total = rows.reduce((s, r) => s + r.full + 14, -14)
    pages.push((ctx) => drawRows(ctx, rows, 48 + Math.max(0, (BOTTOM - 48 - total) / 2.6)))
  }
  return pages
}

/** Il libro pronto da disegnare: { name, pages: [fn], cover, noCoast } */
export async function planBook(cruise, saved, { marks = [], boatName = '', boatPhoto = '' }) {
  const list = cruiseTrips(cruise, saved)
  const trips = []
  for (const s of list) {
    const t = await getTrack(s.id)
    const segments = t ? cleanSegments(t.segments) : []
    if (segments.flat().length) trips.push({ ...t, ...s, segments })
  }
  if (!trips.length) throw new Error('In questi giorni non ci sono navigazioni')
  const photos = trips.flatMap((t) => sortPhotos(t.diary?.photos))
  // In copertina: la foto scelta per questa crociera, se no la barca, se no una della crociera
  const boat = boatPhoto && (await getPhoto(boatPhoto).catch(() => null)) ? boatPhoto : null
  const cover = photos.some((p) => p.id === cruise.cover) ? cruise.cover : boat ?? photos.find((p) => p.h > p.w)?.id ?? photos[0]?.id ?? null
  const days = [...new Set(trips.map((t) => dayOf(t.start)))]
  const body = [...introPages(cruise), ...routePages(trips), ...trips.flatMap((t) => tripPages(t, dayNumber(days[0], dayOf(t.start)), marks))]
  return { name: cruiseName(cruise), cover, pages: [coverPage(cruise, trips, boatName, cover), ...body] }
}
const dayNumber = (first, day) => Math.round((new Date(`${day}T12:00`) - new Date(`${first}T12:00`)) / 86400000) + 1

/** Disegna la pagina i su canvas, larga `px` pixel */
export async function drawPage(book, i, canvas, px = PRINT_PX) {
  const density = px / W
  canvas.width = px
  canvas.height = Math.round(H * density)
  const ctx = canvas.getContext('2d')
  ctx.scale(density, density)
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, W, H + 1)
  await book.pages[i].call(book, ctx, density)
  if (i === 0) return
  ctx.textAlign = 'left'
  ctx.font = `italic 8.5px ${SERIF}`
  ctx.fillStyle = SOFT
  ctx.fillText(clip(ctx, book.name, 300), M, H - 26)
  ctx.textAlign = 'right'
  ctx.fillText(String(i + 1), W - M, H - 26)
  ctx.textAlign = 'left'
}

/** Il PDF intero. onProgress(fatte, totali); stopped() per lasciar perdere (null). */
export async function bookPdf(book, onProgress, stopped = () => false) {
  const canvas = document.createElement('canvas')
  const pages = []
  for (let i = 0; i < book.pages.length; i++) {
    onProgress(i, book.pages.length)
    await drawPage(book, i, canvas)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG))
    if (!blob) throw new Error('Pagina non riuscita: forse manca memoria')
    pages.push({ blob, w: canvas.width, h: canvas.height })
    if (stopped()) return null
    await new Promise((r) => setTimeout(r, 0)) // l'avanzamento si vede
  }
  canvas.width = canvas.height = 0 // Safari iOS: memoria dei fogli
  onProgress(pages.length, pages.length)
  return pagesToPdf(pages, book.name)
}
