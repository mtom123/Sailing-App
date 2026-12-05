import { useEffect, useState } from 'react'
import { AlertTriangle, Copy, Mail, Phone, RotateCcw } from 'lucide-react'
import { useAppStore } from '../store/useAppStore.js'
import { formatCoord, formatDeg, haversine } from '../lib/geo.js'
import { ANCHORAGES } from '../data/anchorages.js'

/*
 * Assistenza medica dal CIRM (Centro Internazionale Radio Medico, Roma):
 * medici di guardia H24, gratis, per tutte le barche, diporto compreso.
 * https://www.cirm-tmas.it
 *
 * La scheda prepara la richiesta come la chiede il CIRM (sigla MEDRAD):
 * barca, posizione, rotta e velocità dall'app; paziente, parametri, sintomi
 * e farmaci da compilare; la farmacia di bordo dalle impostazioni. Si manda
 * per mail o si copia (per un messaggio). Dopo il
 * primo invio, AGGIORNAMENTO rimanda solo posizione e parametri nuovi.
 *
 * I dati restano sul dispositivo (localStorage, CANCELLA li toglie): non
 * vanno nel codice né su un server. Pericolo di vita: prima VHF 16 / 1530.
 */

const CIRM_PHONE = '+390659290263'
const CIRM_MOBILE = '+393297232798'
const CIRM_MAIL = 'telesoccorso@cirm.it'
const CIRM_MAIL_CC = 'medico@cirm.it'
const DRAFT_KEY = 'timone.cirm'

const EMPTY = {
  from: '',
  to: '',
  eta: '',
  aboard: '',
  phone: '',
  age: '',
  sex: '',
  nationality: '',
  role: '',
  weight: '',
  breath: '',
  pulse: '',
  temp: '',
  bpHigh: '',
  bpLow: '',
  spo2: '',
  conscious: '',
  kind: 'malattia',
  symptoms: '',
  accident: '',
  history: '',
  given: '',
  evolution: '',
  sentAt: null,
}

function loadDraft() {
  try {
    return { ...EMPTY, ...JSON.parse(localStorage.getItem(DRAFT_KEY)) }
  } catch {
    return { ...EMPTY }
  }
}

// Età in anni compiuti dalla data di nascita (aaaa-mm-gg)
function ageFrom(birth, now = new Date()) {
  if (!birth) return ''
  const b = new Date(`${birth}T12:00:00`)
  if (Number.isNaN(b.getTime())) return ''
  let age = now.getFullYear() - b.getFullYear()
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) age--
  return String(age)
}


// ---------------------------------------------------- dalla rotta
// Nome di un punto della rotta da dire al CIRM: il nome dato al waypoint, un
// mio marker o un ancoraggio vicini, il comune (OpenStreetMap, con la rete;
// il comune e non la frazione, che può confondere), sennò le coordinate
const near = (p, list, maxM) => {
  let best = null
  for (const q of list) {
    const d = haversine(p.lat, p.lon, q.lat, q.lon)
    if (d <= maxM && (!best || d < best.d)) best = { d, name: q.name }
  }
  return best?.name || null
}
async function placeName(p, marks) {
  if (p.name && !/^WP\s*\d+$/i.test(p.name.trim()) && !/^(barca|mob)$/i.test(p.name.trim())) return p.name.trim()
  const named = near(p, marks.filter((m) => m.name), 1500) || near(p, ANCHORAGES, 2500)
  if (named) return named
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 6000)
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=it&lat=${p.lat.toFixed(4)}&lon=${p.lon.toFixed(4)}`, { signal: ctrl.signal })
    clearTimeout(t)
    const j = await r.json()
    const a = j?.address || {}
    // il comune prima della frazione: "Portoferraio", non "San Giovanni"
    const town = a.city || a.town || a.municipality || a.village || a.hamlet || a.suburb
    if (town) return `presso ${town}`
  } catch {
    // senza rete: le coordinate
  }
  return `${formatCoord(p.lat, true)} ${formatCoord(p.lon, false)}`
}

// Miglia ancora da fare lungo la rotta dalla posizione (dal tratto più vicino)
function remainingNm(wps, gps) {
  const legNm = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon) / 1852
  if (!gps) return wps.slice(1).reduce((s, w, i) => s + legNm(wps[i], w), 0)
  // tratto più vicino alla barca (piano locale, metri)
  const k = 111320
  const cos = Math.cos((gps.lat * Math.PI) / 180)
  let best = { d: Infinity, i: 0 }
  for (let i = 0; i < wps.length - 1; i++) {
    const ax = (wps[i].lon - gps.lon) * k * cos
    const ay = (wps[i].lat - gps.lat) * k
    const bx = (wps[i + 1].lon - gps.lon) * k * cos
    const by = (wps[i + 1].lat - gps.lat) * k
    const vx = bx - ax
    const vy = by - ay
    const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / (vx * vx + vy * vy || 1)))
    const d = Math.hypot(ax + t * vx, ay + t * vy)
    if (d < best.d) best = { d, i }
  }
  const next = best.i + 1
  return legNm(gps, wps[next]) + wps.slice(next + 1).reduce((s, w, j) => s + legNm(wps[next + j], w), 0)
}

const fmtTime = (d) => d.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtUtc = (d) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const field = document.createElement('textarea')
    field.value = text
    document.body.appendChild(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  }
}

// Righe solo se c'è qualcosa da dire
const line = (label, value, unit = '') => (value !== '' && value != null ? `${label}: ${value}${unit}` : null)

function vitals(d, now) {
  const bp = d.bpHigh || d.bpLow ? `${d.bpHigh || '?'}/${d.bpLow || '?'} mmHg` : ''
  return [
    `PARAMETRI (ore ${now.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}, ${fmtUtc(now)})`,
    line('Respiro', d.breath, ' atti/min'),
    line('Polso', d.pulse, ' battiti/min'),
    line('Temperatura', d.temp, ' °C'),
    line('Pressione', bp),
    line('Saturazione', d.spo2, ' %'),
    line('Coscienza', d.conscious),
  ]
}

function position(geo, boat, now) {
  const gps = geo.lat != null && !geo.error
  return [
    `Data e ora: ${fmtTime(now)} (${fmtUtc(now)})`,
    gps ? `Posizione: ${formatCoord(geo.lat, true)} ${formatCoord(geo.lon, false)}` : 'Posizione: GPS non disponibile',
    gps && geo.cog != null && geo.sog != null ? `Rotta ${formatDeg(geo.cog)}° · velocità ${geo.sog.toFixed(1).replace('.', ',')} nodi` : null,
  ]
}

// Telefoni per farsi richiamare: i due salvati nelle impostazioni (si possono
// togliere da questa richiesta) e uno in più scritto qui
function phonesOf(d, boat) {
  return [!d.skipMine && boat.phoneMine?.trim(), !d.skipWife && boat.phoneWife?.trim(), d.phone?.trim()].filter(Boolean).join(', ')
}

function requestText(d, geo, boat, now) {
  const name = (boat.vesselName || 'senza nome').toUpperCase()
  const lines = [
    'MEDRAD – RICHIESTA DI ASSISTENZA MEDICA',
    '',
    `Barca da diporto "${name}"${boat.callSign ? ` · nominativo radio ${boat.callSign.toUpperCase()}` : ''}${boat.mmsi ? ` · MMSI ${boat.mmsi}` : ''}`,
    ...position(geo, boat, now),
    line('Porto di partenza', d.from),
    line('Destinazione', d.to),
    line('Arrivo previsto', d.eta),
    line('Persone a bordo', d.aboard),
    line('Telefoni per richiamarci', phonesOf(d, boat)),
    '',
    'PAZIENTE',
    line('Età', d.age, ' anni'),
    line('Sesso', d.sex),
    line('Nazionalità', d.nationality),
    line('Ruolo a bordo', d.role),
    line('Peso', d.weight, ' kg'),
    '',
    ...vitals(d, now),
    '',
    `PROBLEMA: ${d.kind}`,
    line('Sintomi, dolori (dove, che tipo, da quando)', d.symptoms),
    d.kind === 'infortunio' ? line('Come e dove è successo', d.accident) : null,
    line('Precedenti clinici, allergie, terapie in corso', d.history),
    line('Farmaci già somministrati (quale, quanto, a che ora)', d.given),
    '',
    'FARMACIA DI BORDO',
    boat.pharmacy?.trim() || '(non indicata)',
  ]
  return lines.filter((l) => l != null).join('\r\n')
}

function updateText(d, geo, boat, now) {
  const name = (boat.vesselName || 'senza nome').toUpperCase()
  const lines = [
    `MEDRAD – AGGIORNAMENTO – barca da diporto "${name}"${boat.callSign ? ` (${boat.callSign.toUpperCase()})` : ''}`,
    d.sentAt ? `Prima richiesta: ${fmtTime(new Date(d.sentAt))}` : null,
    '',
    ...position(geo, boat, now),
    '',
    ...vitals(d, now),
    '',
    line('Andamento', d.evolution),
    line('Farmaci somministrati', d.given),
    line('Telefoni per richiamarci', phonesOf(d, boat)),
  ]
  return lines.filter((l) => l != null).join('\r\n')
}

const mailto = (subject, body) =>
  `mailto:${CIRM_MAIL}?cc=${encodeURIComponent(CIRM_MAIL_CC)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`

const input = 'w-full min-w-0 rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-paper outline-none focus:border-phos'

function Field({ label, children, className = '' }) {
  return (
    <label className={`flex min-w-0 flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog ${className}`}>
      {label}
      {children}
    </label>
  )
}

export default function CirmPanel({ geo, route, onSos }) {
  const boat = useAppStore((s) => s.boat)
  const [d, setD] = useState(loadDraft)
  const [copied, setCopied] = useState(false)
  const set = (patch) => setD((cur) => ({ ...cur, ...patch }))
  // Paziente scelto: i suoi dati dalla scheda medica; altra persona: campi vuoti
  const choosePatient = (who) => {
    if (who === 'other') {
      set({ patient: 'other', age: '', sex: '', nationality: '', weight: '', role: '', history: '' })
      return
    }
    const p = boat.medical?.[who] || {}
    set({
      patient: who,
      age: ageFrom(p.birth),
      sex: p.sex || '',
      nationality: p.nationality || '',
      weight: p.weight || '',
      role: p.role || (who === 'me' ? 'skipper' : 'equipaggio'),
      history: p.history || '',
    })
  }

  // La bozza resta sul dispositivo: se l'app si chiude a metà, si riprende da qui
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d))
    } catch {
      // spazio pieno o archiviazione bloccata: si continua senza salvare
    }
  }, [d])

  // Partenza, destinazione e arrivo da una rotta: quella in navigazione da
  // sola (se i campi sono vuoti), oppure una scelta dall'elenco
  const marks = useAppStore((s) => s.marks)
  const [routeBusy, setRouteBusy] = useState(false)
  const routes = [
    ...(route?.waypoints?.length > 1 ? [{ key: 'current', name: route.routeName || 'rotta sulla carta', waypoints: route.waypoints }] : []),
    ...(route?.savedRoutes || []).filter((r) => r.waypoints?.length > 1).map((r) => ({ key: r.id || r.name, name: r.name, waypoints: r.waypoints })),
  ]
  const fillFromRoute = async (r, { navigating = false } = {}) => {
    if (!r) return
    setRouteBusy(true)
    const wps = r.waypoints
    const [from, to] = await Promise.all([placeName(wps[0], marks), placeName(wps[wps.length - 1], marks)])
    const gps = geo.lat != null && !geo.error ? { lat: geo.lat, lon: geo.lon } : null
    let eta = ''
    if (navigating && route?.nav?.etaMs) eta = fmtTime(new Date(route.nav.etaMs))
    else {
      const speed = geo.sog != null && geo.sog > 1 ? geo.sog : route?.planSpeed || 5
      const nm = remainingNm(wps, gps)
      eta = `${fmtTime(new Date(Date.now() + (nm / speed) * 3600000))} (stima: ${nm.toFixed(0)} miglia a ${speed.toFixed(1).replace('.', ',')} nodi)`
    }
    set({ from, to, eta, routeName: r.name })
    setRouteBusy(false)
  }
  useEffect(() => {
    if (route?.navigating && route.waypoints?.length > 1 && !d.from && !d.to) fillFromRoute(routes[0], { navigating: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo all'apertura
  }, [])

  const now = new Date()
  const update = !!d.sentAt
  const subject = update
    ? `MEDRAD aggiornamento - ${(boat.vesselName || 'barca da diporto').toUpperCase()}`
    : `MEDRAD - ${(boat.vesselName || 'barca da diporto').toUpperCase()}${geo.lat != null ? ` - ${formatCoord(geo.lat, true)} ${formatCoord(geo.lon, false)}` : ''}`
  const text = update ? updateText(d, geo, boat, now) : requestText(d, geo, boat, now)

  const send = () => {
    window.location.href = mailto(subject, text)
    if (!update) set({ sentAt: Date.now() })
  }
  const copy = async () => {
    // Copiare non vuol dire aver mandato: si resta sulla richiesta completa
    await copyText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  const clear = () => {
    if (!window.confirm('Cancellare tutti i dati del paziente da questo dispositivo?')) return
    setD({ ...EMPTY })
  }

  const btn = 'touch flex items-center justify-center gap-1.5 rounded-md border px-2 py-2.5 text-[calc(11px*var(--fs))] font-bold tracking-wider'
  return (
    <div className="flex flex-col gap-2.5 p-3">
      {/* Prima di tutto: un pericolo di vita è un'emergenza in mare */}
      <div className="rounded-md border border-danger bg-danger/15 p-2.5 text-[calc(11px*var(--fs))] leading-snug text-paper">
        <div className="flex items-center gap-1.5 font-bold text-danger">
          <AlertTriangle size={14} /> PERICOLO DI VITA
        </div>
        Prima MAYDAY (o PAN PAN MEDICO) sul canale VHF 16, o la Guardia Costiera al 1530: coordina soccorsi ed
        evacuazioni. Il CIRM dà il consiglio medico.
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <a href="tel:1530" className={`${btn} border-danger bg-danger text-white`}>
            <Phone size={14} /> CHIAMA 1530
          </a>
          {onSos && (
            <button type="button" onClick={onSos} className={`${btn} border-danger text-danger`}>
              TESTO PER LA RADIO
            </button>
          )}
        </div>
      </div>

      <div>
        <div className="text-[calc(13px*var(--fs))] font-bold text-paper">CIRM · Centro Internazionale Radio Medico</div>
        <div className="text-[calc(10px*var(--fs))] leading-snug text-fog">
          Medici di guardia 24 ore su 24, gratis, anche per il diporto. Chiamali prima di dare qualunque farmaco.
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <a href={`tel:${CIRM_PHONE}`} className={`${btn} border-phos bg-phos/15 text-phos`}>
            <Phone size={14} /> 06 5929 0263
          </a>
          <a href={`tel:${CIRM_MOBILE}`} className={`${btn} border-phos bg-phos/15 text-phos`}>
            <Phone size={14} /> 329 723 2798
          </a>
        </div>
      </div>

      {/* Chi è il paziente: dalle schede mediche delle impostazioni */}
      <div className="label pt-1">Chi è il paziente?</div>
      <div className="grid grid-cols-3 gap-1.5">
        {[
          ['me', 'IO'],
          ['wife', 'MIA MOGLIE'],
          ['other', 'ALTRA PERSONA'],
        ].map(([who, label]) => (
          <button
            key={who}
            type="button"
            onClick={() => choosePatient(who)}
            className={`${btn} px-1 ${d.patient === who ? 'border-phos bg-phos/15 text-phos' : 'border-line text-paper'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {(d.patient === 'me' || d.patient === 'wife') && !boat.medical?.[d.patient]?.birth && (
        <div className="text-[calc(10px*var(--fs))] leading-snug text-warn">
          Scheda medica vuota: compilala una volta in Impostazioni → Configurazione barca → Schede mediche.
        </div>
      )}

      <div className="label pt-1">Barca e navigazione</div>
      <div className="rounded-md border border-line bg-panel px-2 py-1.5 font-mono text-[calc(11px*var(--fs))] leading-snug text-paper">
        <div>
          {(boat.vesselName || 'Nome della barca: nelle impostazioni').toUpperCase()}
          {boat.callSign ? ` · ${boat.callSign.toUpperCase()}` : ''}
        </div>
        {geo.lat != null && !geo.error ? (
          <div>
            {formatCoord(geo.lat, true)} {formatCoord(geo.lon, false)}
            {geo.cog != null && geo.sog != null ? ` · ${formatDeg(geo.cog)}° ${geo.sog.toFixed(1)} kn` : ''}
          </div>
        ) : (
          <div className="text-warn">GPS non disponibile: la posizione va detta a voce</div>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        {route?.navigating && route.waypoints?.length > 1 ? (
          <button
            type="button"
            disabled={routeBusy}
            onClick={() => fillFromRoute(routes[0], { navigating: true })}
            className={`${btn} flex-1 border-phos bg-phos/10 text-phos`}
          >
            {routeBusy ? 'LEGGO LA ROTTA…' : `DALLA ROTTA IN NAVIGAZIONE${route.routeName ? `: ${route.routeName.toUpperCase()}` : ''}`}
          </button>
        ) : routes.length ? (
          <select
            className={input}
            value=""
            disabled={routeBusy}
            onChange={(e) => fillFromRoute(routes.find((r) => r.key === e.target.value))}
          >
            <option value="">{routeBusy ? 'Leggo la rotta…' : 'Partenza e arrivo da una rotta…'}</option>
            {routes.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[calc(10px*var(--fs))] text-fog">Nessuna rotta: scrivi partenza e arrivo</span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Field label="Partenza">
          <input className={input} value={d.from} onChange={(e) => set({ from: e.target.value })} />
        </Field>
        <Field label="Destinazione">
          <input className={input} value={d.to} onChange={(e) => set({ to: e.target.value })} />
        </Field>
        <Field label="Arrivo previsto">
          <input className={input} value={d.eta} onChange={(e) => set({ eta: e.target.value })} />
        </Field>
        <Field label="Persone a bordo">
          <input className={input} inputMode="numeric" value={d.aboard} onChange={(e) => set({ aboard: e.target.value })} />
        </Field>
      </div>
      <div className="flex flex-col gap-1 text-[calc(10px*var(--fs))] text-fog">
        Telefoni per richiamarvi
        {(boat.phoneMine?.trim() || boat.phoneWife?.trim()) && (
          <div className="flex flex-wrap gap-1.5">
            {[
              ['skipMine', 'Il mio', boat.phoneMine],
              ['skipWife', 'Mia moglie', boat.phoneWife],
            ]
              .filter(([, , n]) => n?.trim())
              .map(([key, who, n]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => set({ [key]: !d[key] })}
                  className={`touch rounded-full border px-2.5 py-1.5 text-[calc(10px*var(--fs))] ${d[key] ? 'border-line text-fog line-through' : 'border-phos bg-phos/15 text-phos'}`}
                >
                  {d[key] ? '' : '✓ '}
                  {who} · {n.trim()}
                </button>
              ))}
          </div>
        )}
        <input className={input} inputMode="tel" placeholder="un altro numero" value={d.phone} onChange={(e) => set({ phone: e.target.value })} />
        {!boat.phoneMine?.trim() && !boat.phoneWife?.trim() && (
          <span className="leading-snug">Il tuo numero e quello di tua moglie: salvali una volta in Impostazioni → Configurazione barca.</span>
        )}
      </div>

      <div className="label pt-1">Paziente</div>
      <div className="grid grid-cols-3 gap-1.5">
        <Field label="Età">
          <input className={input} inputMode="numeric" value={d.age} onChange={(e) => set({ age: e.target.value })} />
        </Field>
        <Field label="Sesso">
          <select className={input} value={d.sex} onChange={(e) => set({ sex: e.target.value })}>
            <option value="" />
            <option>maschio</option>
            <option>femmina</option>
          </select>
        </Field>
        <Field label="Peso (kg)">
          <input className={input} inputMode="numeric" value={d.weight} onChange={(e) => set({ weight: e.target.value })} />
        </Field>
        <Field label="Nazionalità" className="col-span-2">
          <input className={input} value={d.nationality} onChange={(e) => set({ nationality: e.target.value })} />
        </Field>
        <Field label="Ruolo">
          <input className={input} placeholder="skipper, ospite…" value={d.role} onChange={(e) => set({ role: e.target.value })} />
        </Field>
      </div>

      <div className="label pt-1">Parametri, misurati adesso</div>
      <div className="grid grid-cols-3 gap-1.5">
        <Field label="Respiro /min">
          <input className={input} inputMode="numeric" value={d.breath} onChange={(e) => set({ breath: e.target.value })} />
        </Field>
        <Field label="Polso /min">
          <input className={input} inputMode="numeric" value={d.pulse} onChange={(e) => set({ pulse: e.target.value })} />
        </Field>
        <Field label="Temperatura °C">
          <input className={input} inputMode="decimal" value={d.temp} onChange={(e) => set({ temp: e.target.value })} />
        </Field>
        <Field label="Pressione max">
          <input className={input} inputMode="numeric" value={d.bpHigh} onChange={(e) => set({ bpHigh: e.target.value })} />
        </Field>
        <Field label="Pressione min">
          <input className={input} inputMode="numeric" value={d.bpLow} onChange={(e) => set({ bpLow: e.target.value })} />
        </Field>
        <Field label="Saturazione %">
          <input className={input} inputMode="numeric" value={d.spo2} onChange={(e) => set({ spo2: e.target.value })} />
        </Field>
        <Field label="Coscienza" className="col-span-3">
          <select className={input} value={d.conscious} onChange={(e) => set({ conscious: e.target.value })}>
            <option value="" />
            <option>sveglio e orientato</option>
            <option>confuso</option>
            <option>risponde solo se chiamato</option>
            <option>risponde solo al dolore</option>
            <option>non risponde</option>
          </select>
        </Field>
      </div>

      {update ? (
        <Field label="Come sta adesso (andamento dall'ultima comunicazione)">
          <textarea className={input} rows={3} value={d.evolution} onChange={(e) => set({ evolution: e.target.value })} />
        </Field>
      ) : (
        <>
          <div className="label pt-1">Il problema</div>
          <div className="grid grid-cols-2 gap-1.5">
            {['malattia', 'infortunio'].map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => set({ kind: k })}
                className={`${btn} ${d.kind === k ? 'border-phos bg-phos/15 text-phos' : 'border-line text-fog'}`}
              >
                {k.toUpperCase()}
              </button>
            ))}
          </div>
          <Field label="Sintomi e dolori: dove, che tipo, da quando">
            <textarea className={input} rows={3} value={d.symptoms} onChange={(e) => set({ symptoms: e.target.value })} />
          </Field>
          {d.kind === 'infortunio' && (
            <Field label="Come e dove è successo">
              <textarea className={input} rows={2} value={d.accident} onChange={(e) => set({ accident: e.target.value })} />
            </Field>
          )}
          <Field label="Precedenti clinici, allergie, terapie in corso">
            <textarea className={input} rows={2} value={d.history} onChange={(e) => set({ history: e.target.value })} />
          </Field>
        </>
      )}
      <Field label="Farmaci già dati: quale, quanto, a che ora">
        <textarea className={input} rows={2} value={d.given} onChange={(e) => set({ given: e.target.value })} />
      </Field>
      {!update && (
        <div className="text-[calc(10px*var(--fs))] leading-snug text-fog">
          Farmacia di bordo:{' '}
          {boat.pharmacy?.trim() ? (
            <span className="text-paper">{boat.pharmacy.trim().split('\n').length} voci dalle impostazioni, vanno nella richiesta</span>
          ) : (
            <span className="text-warn">non indicata. Scrivila una volta in Impostazioni → Configurazione barca</span>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-1.5 pt-1">
        <button type="button" onClick={send} className={`${btn} col-span-2 border-phos bg-phos text-[#0a1620]`}>
          <Mail size={14} /> {update ? 'MANDA AGGIORNAMENTO AL CIRM' : 'MANDA LA RICHIESTA AL CIRM'}
        </button>
        <button type="button" onClick={copy} className={`${btn} col-span-2 border-line text-paper`}>
          <Copy size={14} /> {copied ? 'COPIATO' : 'COPIA TESTO'}
        </button>
      </div>
      <div className="text-[calc(10px*var(--fs))] leading-snug text-fog">
        La mail parte da Mail dell'iPad verso {CIRM_MAIL} (copia a {CIRM_MAIL_CC}); senza rete resta in uscita e parte appena
        c'è campo. COPIA TESTO serve per mandarla con un messaggio. I dati restano solo su
        questo dispositivo.
      </div>
      <div className="flex gap-1.5 border-t border-line pt-2">
        {update && (
          <button type="button" onClick={() => set({ sentAt: null })} className={`${btn} flex-1 border-line text-fog`}>
            <RotateCcw size={13} /> RICHIESTA COMPLETA
          </button>
        )}
        <button type="button" onClick={clear} className={`${btn} flex-1 border-line text-fog`}>
          CANCELLA DATI
        </button>
      </div>
    </div>
  )
}
