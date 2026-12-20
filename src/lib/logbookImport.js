import { putTrack, listTracks } from './trackStore.js'
import { trackStats } from './trackStats.js'
import { cleanSegments } from './trackFilter.js'
import { haversine } from './geo.js'
import { logTargets } from './diary.js'

/*
 * Importazione dal file CSV dell'app Logbook (logbook-app.com): una riga ogni
 * minuto o due, con posizione, rotta, velocità, vento, nuvole, aria,
 * pressione, ore motore e annotazioni. Le righe si dividono in navigazioni
 * dove il registro si ferma per più di tre ore; ognuna diventa una pagina del
 * diario. Il registro ogni mezz'ora prende i valori del Logbook; quello che
 * manca (onde, corrente, umidità…) si chiede dopo a Open-Meteo, come per le
 * tracce di TIMONE. Il CSV ha l'ora del telefono: si legge come ora locale.
 */

const TRIP_GAP_MS = 3 * 3600000
const SEG_GAP_MS = 20 * 60000
const MIN_NM = 0.5
const NEAR_MS = 15 * 60000

// CSV con il punto e virgola e i campi tra virgolette (anche con "" dentro)
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ';') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field || row.length) rows.push([...row, field])
  return rows
}

const num = (s) => {
  const v = parseFloat(String(s ?? '').replace(',', '.'))
  return Number.isFinite(v) ? v : null
}

// "2026-08-12 09:55:03", ora del telefono
function localTime(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(s).trim())
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : null
}

/** Le righe del CSV come punti: { t, lat, lon, sog, cog, acc, wind, dir, cloud, temp, hPa, eng, note } */
export function readLogbook(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''))
  const head = (rows[0] || []).map((h) => h.trim())
  const col = (start) => head.findIndex((h) => h.startsWith(start))
  const c = {
    t: col('Ora'),
    lat: col('Latitudine'),
    lon: col('Longitudine'),
    cog: col('COG'),
    acc: col('Precisione GPS'),
    sog: col('SOG (calcolata)'),
    sog2: col('SOG'),
    wind: col('Velocità del vento'),
    dir: col('Direzione del vento'),
    cloud: col('Nuvolosità'),
    temp: col('Temp. aria'),
    hPa: col('Pressione'),
    eng: col('Ore motore 1'),
    note: col('Note'),
    pos: col('Posizione'),
  }
  if (c.t < 0 || c.lat < 0 || c.lon < 0) throw new Error('Non sembra il CSV di Logbook: mancano ora e posizione')
  const pts = []
  for (const r of rows.slice(1)) {
    const t = localTime(r[c.t])
    const lat = num(r[c.lat])
    const lon = num(r[c.lon])
    if (t == null || lat == null || lon == null || (lat === 0 && lon === 0) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    const dir = num(r[c.dir])
    const cloud = num(r[c.cloud])
    pts.push({
      t,
      lat,
      lon,
      sog: num(r[c.sog]) ?? num(r[c.sog2]),
      cog: num(r[c.cog]),
      acc: num(r[c.acc]),
      // Senza dato il Logbook scrive "-", "--" o -1
      wind: num(r[c.wind]),
      dir: dir != null && dir >= 0 ? dir : null,
      cloud: cloud != null && cloud >= 0 ? cloud : null,
      temp: num(r[c.temp]),
      hPa: num(r[c.hPa]),
      eng: num(r[c.eng]),
      note: c.note >= 0 ? (r[c.note] || '').trim() : '',
      pos: c.pos >= 0 ? (r[c.pos] || '').trim() : '',
    })
  }
  pts.sort((a, b) => a.t - b.t)
  return pts.filter((p, i) => i === 0 || p.t !== pts[i - 1].t)
}

/**
 * Il posto dalla descrizione del Logbook: "0.4M a ESE di Porto di Lavente;
 * Vulcano; …" → "Porto di Lavente". '' se dice solo il mare.
 */
export function placeHint(pos) {
  let s = String(pos || '').split(';')[0].trim()
  s = s.replace(/^[\d.,]+\s*M\s+/i, '').replace(/^a\s+\S+\s+di\s+/i, '')
  s = s.replace(/^(Faro|Light|Pier|Segno cardinale del (nord|sud|est|ovest)|Baia di ancoraggio)\s+/i, '')
  s = s.replace(/^di\s+/i, '').replace(/\s*\(\d+\).*$/, '').replace(/\s+(Flash|light|beacon)\b.*$/i, '').replace(/,.*$/, '').trim()
  return /^(Mar|Golfo|Canale|Bocche|TSS|Mole)\b/i.test(s) ? '' : s
}

// Il primo posto descritto vicino a un capo della navigazione
const hintAt = (list) => list.map((p) => placeHint(p.pos)).find(Boolean) || ''

const r0 = (v) => (v == null ? null : Math.round(v))
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10)
const comma = (v) => v.toFixed(1).replace('.', ',')

function toTrip(pts) {
  const start = pts[0].t
  const end = pts[pts.length - 1].t
  const segments = [[]]
  pts.forEach((p, i) => {
    if (i && p.t - pts[i - 1].t > SEG_GAP_MS) segments.push([])
    segments[segments.length - 1].push([Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6, p.t, r1(p.sog), r0(p.acc)])
  })
  // Registro ogni mezz'ora dai valori del Logbook; i vuoti si chiedono dopo
  const log = logTargets(segments).map((g) => {
    const p = pts.reduce((a, b) => (Math.abs(b.t - g.t) < Math.abs(a.t - g.t) ? b : a))
    const ok = Math.abs(p.t - g.t) <= NEAR_MS
    return {
      t: g.t,
      lat: Math.round(g.lat * 1e4) / 1e4,
      lon: Math.round(g.lon * 1e4) / 1e4,
      src: 'logbook',
      wind: ok ? r0(p.wind) : null,
      dir: ok && p.wind != null ? r0(p.dir) : null,
      cloud: ok ? r0(p.cloud) : null,
      temp: ok ? r0(p.temp) : null,
      hPa: ok ? r0(p.hPa) : null,
    }
  })
  // Ore motore solo se tornano: il Logbook segue anche altre barche
  const e0 = pts.find((p) => p.eng != null)?.eng
  const e1 = [...pts].reverse().find((p) => p.eng != null)?.eng
  const engOk = e0 != null && e1 != null && e1 >= e0 && e1 - e0 <= (end - start) / 3600000 + 0.5
  const events = pts.filter((p) => p.note).map((p) => ({ t: p.t, text: p.note }))
  return {
    id: `lb${start}`,
    name: `Navigazione del ${new Date(start).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })}`,
    start,
    end,
    segments,
    stats: trackStats(cleanSegments(segments), start, end),
    source: 'logbook',
    diary: {
      log,
      logDone: false,
      fromHint: hintAt(pts.slice(0, 15)),
      toHint: hintAt(pts.slice(-15).reverse()),
      ...(engOk ? { oreInizio: comma(e0), oreFine: comma(e1) } : {}),
      ...(events.length ? { events } : {}),
    },
  }
}

/**
 * Importa il CSV: { added, already, short }. Le navigazioni che si
 * sovrappongono a una già nel diario (anche importata prima) si saltano.
 */
export async function importLogbook(file) {
  const pts = readLogbook(await file.text())
  if (!pts.length) throw new Error('Nel file non ci sono posizioni')
  const groups = [[pts[0]]]
  for (const p of pts.slice(1)) {
    if (p.t - groups[groups.length - 1].at(-1).t > TRIP_GAP_MS) groups.push([p])
    else groups[groups.length - 1].push(p)
  }
  const saved = await listTracks()
  const overlaps = (a, b) => saved.some((t) => t.start <= b && (t.end ?? t.start) >= a)
  const n = { added: 0, already: 0, short: 0 }
  for (const g of groups) {
    let m = 0
    for (let i = 1; i < g.length; i++) m += haversine(g[i - 1].lat, g[i - 1].lon, g[i].lat, g[i].lon)
    if (g.length < 3 || m / 1852 < MIN_NM) {
      n.short++
      continue
    }
    if (overlaps(g[0].t, g.at(-1).t)) {
      n.already++
      continue
    }
    await putTrack(toTrip(g))
    n.added++
  }
  return n
}
