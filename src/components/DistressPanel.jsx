import { useEffect, useState } from 'react'
import { Phone, Radio } from 'lucide-react'
import { useAppStore } from '../store/useAppStore.js'
import { formatCoord } from '../lib/geo.js'
import CirmPanel from './CirmPanel.jsx'

/*
 * Chiamata di soccorso: il testo da leggere alla radio (VHF 16) o al
 * telefono (1530), già compilato con barca, nominativo, MMSI e posizione GPS
 * aggiornata. MAYDAY (pericolo grave e imminente), PAN PAN (urgenza), PAN PAN
 * MEDICO (malato o ferito: poi la scheda CIRM), SÉCURITÉ (avvisi per la
 * sicurezza della navigazione). In italiano o in inglese,
 * con il nominativo compitato nell'alfabeto fonetico.
 *
 * La Guardia Costiera prende i soccorsi solo a voce o col DSC: niente mail.
 * Schema standard delle procedure radio; dopo il corso SRC si allinea alla
 * formula insegnata.
 */

const PHONETIC = {
  A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India',
  J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo',
  S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu',
  0: 'Zero', 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine',
}
const spell = (s) =>
  (s || '')
    .toUpperCase()
    .split('')
    .map((c) => PHONETIC[c])
    .filter(Boolean)
    .join(' ')
// Cifre in radio: una alla volta, in parole inglesi come nel nominativo
const DIGIT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
const digits = (s) =>
  (s || '')
    .replace(/\D/g, '')
    .split('')
    .map((c) => DIGIT_WORDS[c])
    .join(' ')
// Ogni numero di una riga detto a cifre (12,5 → One Two virgola Five)
const sayNumbers = (text, it) =>
  text.replace(/\d+(?:[.,]\d+)?/g, (num) =>
    num
      .split(/[.,]/)
      .map((part) => digits(part))
      .join(it ? ' virgola ' : ' decimal ')
  )

// Natura del pericolo: testo italiano e inglese, tipo di chiamata suggerito
const NATURES = [
  { id: 'fire', it: 'incendio a bordo', en: 'fire on board', type: 'mayday' },
  { id: 'flooding', it: 'imbarchiamo acqua', en: 'taking water', type: 'mayday' },
  { id: 'sinking', it: 'stiamo affondando', en: 'sinking', type: 'mayday' },
  { id: 'mob', it: 'uomo a mare', en: 'man overboard', type: 'mayday' },
  { id: 'capsized', it: 'barca capovolta', en: 'capsized', type: 'mayday' },
  { id: 'collision', it: 'collisione', en: 'collision', type: 'mayday' },
  { id: 'medical', it: 'persona malata o ferita grave', en: 'seriously ill or injured person', type: 'medico' },
  { id: 'aground', it: 'incagliati', en: 'aground', type: 'panpan' },
  { id: 'adrift', it: 'avaria a motore e timone, alla deriva', en: 'engine and steering failure, adrift', type: 'panpan' },
  { id: 'other', it: '', en: '', type: 'panpan' },
  // Sécurité: avvisi per la sicurezza della navigazione
  { id: 'debris', it: 'container o tronco alla deriva', en: 'floating container or log adrift', type: 'securite' },
  { id: 'mark', it: 'segnale o boa spento o fuori posto', en: 'navigation mark unlit or out of position', type: 'securite' },
  { id: 'derelict', it: 'barca abbandonata alla deriva', en: 'abandoned boat adrift', type: 'securite' },
  { id: 'nets', it: 'reti o attrezzi da pesca in mare', en: 'fishing nets or gear in the water', type: 'securite' },
  { id: 'restricted', it: 'navighiamo con manovrabilità limitata', en: 'restricted in our ability to manoeuvre', type: 'securite' },
]
// Gruppo delle nature per tipo di chiamata: soccorso e urgenza, oppure sicurezza
const natureGroup = (type) => (type === 'securite' ? 'securite' : 'help')
const groupOf = (n) => (n.type === 'securite' ? 'securite' : 'help')

const TYPES = [
  { id: 'mayday', label: 'MAYDAY', hint: 'pericolo grave e imminente per persone o barca' },
  { id: 'panpan', label: 'PAN PAN', hint: 'urgenza, senza pericolo immediato' },
  { id: 'medico', label: 'PAN PAN MEDICO', hint: 'malato o ferito a bordo' },
  {
    id: 'securite',
    label: 'SÉCURITÉ',
    hint: 'avviso per la sicurezza della navigazione: ostacoli, segnali, meteo. Si annuncia sul 16; se il messaggio è lungo si indica un canale di lavoro e lo si legge lì',
  },
]

const DRAFT_KEY = 'timone.sos'
function loadDraft() {
  try {
    return { type: 'mayday', nature: 'fire', other: '', aboard: '', extra: '', lang: 'it', ...JSON.parse(localStorage.getItem(DRAFT_KEY)) }
  } catch {
    return { type: 'mayday', nature: 'fire', other: '', aboard: '', extra: '', lang: 'it' }
  }
}

// Posizione detta in radio, a cifre: gradi (2 per la latitudine, 3 per la
// longitudine) e primi con un decimale. Accanto, la stessa in numeri
export function spokenPos(lat, lon, lang) {
  const it = lang === 'it'
  const part = (v, isLat) => {
    const a = Math.abs(v)
    let deg = Math.floor(a)
    let min = Math.round((a - deg) * 600) / 10
    if (min >= 60) {
      deg += 1
      min = 0
    }
    const [mi, md] = min.toFixed(1).split('.')
    const hemi = isLat ? (v >= 0 ? (it ? 'Nord' : 'North') : it ? 'Sud' : 'South') : v >= 0 ? (it ? 'Est' : 'East') : it ? 'Ovest' : 'West'
    const spoken = `${digits(String(deg).padStart(isLat ? 2 : 3, '0'))} ${it ? 'gradi' : 'degrees'}, ${digits(mi.padStart(2, '0'))} ${it ? 'virgola' : 'decimal'} ${digits(md)} ${it ? 'primi' : 'minutes'} ${hemi}`
    const written = `${String(deg).padStart(isLat ? 2 : 3, '0')}° ${mi.padStart(2, '0')}${it ? ',' : '.'}${md}' ${hemi[0] === 'O' ? 'W' : hemi[0]}`
    return { spoken, written }
  }
  const a = part(lat, true)
  const b = part(lon, false)
  return { spoken: `${a.spoken} — ${b.spoken}`, written: `${a.written}  ${b.written}` }
}

export function script({ type, nature, other, aboard, extra, lang }, boat, pos) {
  const it = lang === 'it'
  const name = (boat.vesselName || (it ? 'nome della barca' : 'vessel name')).toUpperCase()
  const kind = it ? 'barca a vela' : 'sailing yacht'
  const cs = boat.callSign ? `${it ? 'nominativo' : 'call sign'} ${spell(boat.callSign)}` : null
  const mmsi = boat.mmsi ? `MMSI ${digits(boat.mmsi)}` : null
  const n = NATURES.find((x) => x.id === nature) || NATURES[0]
  const what = (nature === 'other' ? other : it ? n.it : n.en) || (it ? '(natura del pericolo)' : '(nature of distress)')
  const signal = type === 'mayday' ? 'MAYDAY' : type === 'medico' ? 'PAN PAN MEDICO' : type === 'securite' ? 'SÉCURITÉ' : 'PAN PAN'
  const posLine = pos
    ? `${it ? 'POSIZIONE' : 'MY POSITION'} ${pos.spoken}`
    : it
      ? 'POSIZIONE: (GPS non disponibile: dire dove si è, rilevamento e distanza da un punto noto)'
      : 'MY POSITION: (no GPS: bearing and distance from a known point)'
  const help =
    type === 'mayday'
      ? it
        ? 'Richiediamo assistenza immediata'
        : 'I require immediate assistance'
      : type === 'medico'
        ? it
          ? 'Richiediamo assistenza medica'
          : 'I require medical assistance'
        : it
          ? 'Richiediamo assistenza'
          : 'I require assistance'
  // Sécurité: chi siamo, l'avviso, dove; niente richiesta di assistenza
  if (type === 'securite') {
    return [
      `${signal} ${signal} ${signal}`,
      it ? 'A TUTTE LE STAZIONI, A TUTTE LE STAZIONI, A TUTTE LE STAZIONI' : 'ALL STATIONS ALL STATIONS ALL STATIONS',
      `${it ? 'QUI' : 'THIS IS'} ${kind} ${name} ${name} ${name}`,
      [cs, mmsi].filter(Boolean).join(', '),
      what.toUpperCase(),
      pos ? `${it ? 'IN POSIZIONE' : 'IN POSITION'} ${pos.spoken}` : it ? 'IN POSIZIONE: (dove, rilevamento e distanza da un punto noto)' : 'IN POSITION: (bearing and distance from a known point)',
      extra?.trim() || null,
      it ? 'PASSO E CHIUDO' : 'OUT',
    ]
      .filter(Boolean)
      .map((l) => (l.startsWith('IN POS') ? l : sayNumbers(l, it)))
  }
  const loa = boat.loaM ? `${String(boat.loaM).replace('.', it ? ',' : '.')} ${it ? 'metri' : 'metres'}` : null
  const desc = boat.rescueDescription?.trim() || [boat.name, loa].filter(Boolean).join(', ')
  const lines = []
  if (type === 'mayday') {
    lines.push('MAYDAY MAYDAY MAYDAY')
    lines.push(`${it ? 'QUI' : 'THIS IS'} ${kind} ${name} ${name} ${name}`)
    lines.push([cs, mmsi].filter(Boolean).join(', '))
    lines.push(`MAYDAY ${name}${boat.callSign ? `, ${spell(boat.callSign)}` : ''}`)
  } else {
    lines.push(`${signal} ${signal} ${signal}`)
    lines.push(it ? 'A TUTTE LE STAZIONI, A TUTTE LE STAZIONI, A TUTTE LE STAZIONI' : 'ALL STATIONS ALL STATIONS ALL STATIONS')
    lines.push(`${it ? 'QUI' : 'THIS IS'} ${kind} ${name} ${name} ${name}`)
    lines.push([cs, mmsi].filter(Boolean).join(', '))
  }
  lines.push(posLine)
  lines.push(what.toUpperCase())
  lines.push(help)
  if (aboard) lines.push(it ? `${aboard} persone a bordo` : `${aboard} persons on board`)
  if (desc) lines.push(desc)
  if (extra?.trim()) lines.push(extra.trim())
  lines.push(it ? 'PASSO' : 'OVER')
  // tutti i numeri a cifre, come si dicono in radio (la posizione lo è già)
  return lines.filter(Boolean).map((l) => (l === posLine ? l : sayNumbers(l, it)))
}

export function DistressPanel({ geo, mob, onMedical }) {
  const boat = useAppStore((s) => s.boat)
  const [d, setD] = useState(loadDraft)
  const set = (patch) => setD((cur) => ({ ...cur, ...patch }))
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d))
    } catch {
      // archiviazione bloccata: si continua senza salvare
    }
  }, [d])
  // Dopo un MOB la scheda propone subito "uomo a mare"
  useEffect(() => {
    if (mob) set({ type: 'mayday', nature: 'mob' })
  }, [mob?.ts]) // eslint-disable-line react-hooks/exhaustive-deps

  const gps = geo.lat != null && !geo.error
  const pos = gps ? spokenPos(geo.lat, geo.lon, d.lang) : null
  const lines = script(d, boat, pos)
  const btn = 'touch flex items-center justify-center gap-1.5 rounded-md border px-2 py-2.5 text-[calc(11px*var(--fs))] font-bold tracking-wider'
  const input = 'w-full min-w-0 rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-paper outline-none focus:border-phos'

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="grid grid-cols-2 gap-1.5">
        <a href="tel:1530" className={`${btn} border-danger bg-danger text-white`}>
          <Phone size={14} /> 1530
        </a>
        <a href="tel:112" className={`${btn} border-danger bg-danger/20 text-danger`}>
          <Phone size={14} /> 112
        </a>
      </div>
      <div className="flex items-start gap-1.5 rounded-md border border-line px-2 py-1.5 text-[calc(10px*var(--fs))] leading-snug text-fog">
        <Radio size={13} className="mt-px flex-none text-phos" />
        <span>
          VHF: canale 16, alta potenza. Col DSC: tieni premuto il tasto DISTRESS per 5 secondi (manda MMSI e posizione),
          aspetta la conferma, poi leggi il messaggio sul 16.
        </span>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {TYPES.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              const keep = NATURES.find((n) => n.id === d.nature && n.id !== 'other' && groupOf(n) === natureGroup(t.id))
              const first = NATURES.find((n) => n.id !== 'other' && groupOf(n) === natureGroup(t.id))
              set({ type: t.id, nature: t.id === 'medico' ? 'medical' : keep ? d.nature : d.nature === 'other' ? 'other' : first.id })
            }}
            className={`${btn} px-1 ${d.type === t.id ? 'border-danger bg-danger/20 text-danger' : 'border-line text-fog'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="text-[calc(10px*var(--fs))] text-fog">{TYPES.find((t) => t.id === d.type)?.hint}</div>

      <div className="label pt-1">Cosa succede</div>
      <div className="grid grid-cols-2 gap-1.5">
        {NATURES.filter((n) => n.id !== 'other' && groupOf(n) === natureGroup(d.type)).map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => set({ nature: n.id, type: d.type === 'securite' ? 'securite' : n.type })}
            className={`${btn} px-1 text-[calc(10px*var(--fs))] ${d.nature === n.id ? 'border-phos bg-phos/15 text-phos' : 'border-line text-paper'}`}
          >
            {n.it}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <span className="label">Da leggere</span>
        <span className="ml-auto flex gap-1">
          {[
            ['it', 'ITALIANO'],
            ['en', 'ENGLISH'],
          ].map(([l, label]) => (
            <button
              key={l}
              type="button"
              onClick={() => set({ lang: l })}
              className={`rounded border px-2 py-1 text-[calc(10px*var(--fs))] font-bold ${d.lang === l ? 'border-phos bg-phos/15 text-phos' : 'border-line text-fog'}`}
            >
              {label}
            </button>
          ))}
        </span>
      </div>
      {/* Grande e a righe brevi: si legge al microfono una riga alla volta */}
      <div className="rounded-md border-2 border-danger bg-panel px-3 py-2.5 text-[calc(15px*var(--fs))] font-semibold leading-snug text-paper">
        {lines.map((l, i) => (
          <div key={i} className={i === 0 ? 'text-danger' : ''}>
            {l}
          </div>
        ))}
      </div>
      {pos && <div className="font-mono text-[calc(11px*var(--fs))] text-fog">Posizione in cifre: {pos.written}</div>}
      {!gps && <div className="text-[calc(10px*var(--fs))] text-warn">GPS non disponibile: la posizione non è nel testo.</div>}
      <div className="label pt-1">Da aggiungere al testo</div>
      <label className="flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
        Altro (scrivilo tu)
        <input className={input} value={d.other} onChange={(e) => set({ other: e.target.value, nature: e.target.value ? 'other' : d.nature })} />
      </label>
      <div className="grid grid-cols-3 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
          Persone a bordo
          <input className={input} inputMode="numeric" value={d.aboard} onChange={(e) => set({ aboard: e.target.value })} />
        </label>
        <label className="col-span-2 flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
          Altre informazioni
          <input className={input} placeholder="es. abbandoniamo la barca sulla zattera" value={d.extra} onChange={(e) => set({ extra: e.target.value })} />
        </label>
      </div>

      {mob && d.nature === 'mob' && (
        <div className="text-[calc(10px*var(--fs))] text-fog">
          Uomo in acqua dalle {new Date(mob.ts).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })} a{' '}
          {formatCoord(mob.lat, true)} {formatCoord(mob.lon, false)}: dillo nel messaggio.
        </div>
      )}
      {d.type === 'medico' && (
        <button type="button" onClick={onMedical} className={`${btn} border-phos bg-phos/15 text-phos`}>
          POI: CONSIGLIO MEDICO DAL CIRM
        </button>
      )}
      {!boat.rescueDescription?.trim() && (
        <div className="text-[calc(10px*var(--fs))] leading-snug text-fog">
          Descrizione della barca per chi cerca (colore, zattera, EPIRB): scrivila una volta in Impostazioni → Configurazione
          barca.
        </div>
      )}
    </div>
  )
}

// Pannello del pulsante SOS: soccorso (Guardia Costiera) e medico (CIRM)
export default function EmergencyPanel({ geo, route, mob }) {
  const [tab, setTab] = useState(() => {
    try {
      return sessionStorage.getItem('timone.sosTab') || 'sos'
    } catch {
      return 'sos'
    }
  })
  const choose = (t) => {
    setTab(t)
    try {
      sessionStorage.setItem('timone.sosTab', t)
    } catch {
      // niente
    }
  }
  return (
    <div>
      <div className="grid grid-cols-2 border-b border-line">
        {[
          ['sos', 'SOCCORSO · 1530'],
          ['cirm', 'MEDICO · CIRM'],
        ].map(([t, label]) => (
          <button
            key={t}
            type="button"
            onClick={() => choose(t)}
            className={`border-b-[3px] py-2.5 text-[calc(11px*var(--fs))] font-bold ${tab === t ? 'border-danger bg-danger/10 text-danger' : 'border-transparent text-fog'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'sos' ? <DistressPanel geo={geo} mob={mob} onMedical={() => choose('cirm')} /> : <CirmPanel geo={geo} route={route} onSos={() => choose('sos')} />}
    </div>
  )
}
