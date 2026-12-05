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

// Alfabeto fonetico internazionale: le lettere si compitano così anche in italiano
const PHONETIC = {
  A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India',
  J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo',
  S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu',
}
// Cifre in radio, una alla volta, nella lingua del testo
const DIGIT_WORDS = {
  it: ['Zero', 'Uno', 'Due', 'Tre', 'Quattro', 'Cinque', 'Sei', 'Sette', 'Otto', 'Nove'],
  en: ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'],
}
const digitWord = (c, it) => DIGIT_WORDS[it ? 'it' : 'en'][c]
const spell = (s, it) =>
  (s || '')
    .toUpperCase()
    .split('')
    .map((c) => PHONETIC[c] || (/\d/.test(c) ? digitWord(c, it) : null))
    .filter(Boolean)
    .join(' ')
const digits = (s, it) =>
  (s || '')
    .replace(/\D/g, '')
    .split('')
    .map((c) => digitWord(c, it))
    .join(' ')
// Ogni numero di una riga detto a cifre (12,5 → Uno Due virgola Cinque)
const sayNumbers = (text, it) =>
  text.replace(/\d+(?:[.,]\d+)?/g, (num) =>
    num
      .split(/[.,]/)
      .map((part) => digits(part, it))
      .join(it ? ' virgola ' : ' decimal ')
  )

// Cosa succede, per tipo di chiamata: testo italiano e inglese
const NATURES = [
  // MAYDAY: pericolo grave e imminente
  { id: 'fire', it: 'incendio a bordo', en: 'fire on board', type: 'mayday' },
  { id: 'flooding', it: 'imbarchiamo acqua', en: 'taking water', type: 'mayday' },
  { id: 'sinking', it: 'stiamo affondando', en: 'sinking', type: 'mayday' },
  { id: 'mob', it: 'uomo a mare', en: 'man overboard', type: 'mayday' },
  { id: 'capsized', it: 'barca capovolta', en: 'capsized', type: 'mayday' },
  { id: 'collision', it: 'collisione con danni gravi', en: 'collision with serious damage', type: 'mayday' },
  { id: 'abandon', it: 'abbandoniamo la barca', en: 'abandoning the vessel', type: 'mayday' },
  { id: 'lifethreat', it: 'persona in pericolo di vita', en: 'person in danger of life', type: 'mayday' },
  // PAN PAN: urgenza, senza pericolo immediato
  { id: 'engine', it: 'avaria al motore', en: 'engine failure', type: 'panpan' },
  { id: 'steering', it: 'avaria al timone', en: 'steering failure', type: 'panpan' },
  { id: 'dismasted', it: 'disalberati', en: 'dismasted', type: 'panpan' },
  { id: 'propeller', it: "cima nell'elica", en: 'rope around the propeller', type: 'panpan' },
  { id: 'adrift', it: 'alla deriva senza propulsione', en: 'adrift without propulsion', type: 'panpan' },
  { id: 'aground', it: 'incagliati, senza pericolo immediato', en: 'aground, no immediate danger', type: 'panpan' },
  { id: 'fuel', it: 'senza carburante', en: 'out of fuel', type: 'panpan' },
  { id: 'towing', it: 'chiediamo un rimorchio', en: 'requesting a tow', type: 'panpan' },
  // PAN PAN MEDICO: malato o ferito a bordo
  { id: 'injury', it: 'persona ferita, trauma', en: 'injured person, trauma', type: 'medico' },
  { id: 'bleeding', it: 'emorragia', en: 'heavy bleeding', type: 'medico' },
  { id: 'chest', it: 'dolore al petto', en: 'chest pain', type: 'medico' },
  { id: 'breathing', it: 'difficoltà a respirare', en: 'breathing difficulty', type: 'medico' },
  { id: 'unconscious', it: 'persona che ha perso conoscenza', en: 'unconscious person', type: 'medico' },
  { id: 'hypothermia', it: 'ipotermia', en: 'hypothermia', type: 'medico' },
  { id: 'burn', it: 'ustione', en: 'burn injury', type: 'medico' },
  { id: 'allergy', it: 'reazione allergica grave', en: 'severe allergic reaction', type: 'medico' },
  // SÉCURITÉ: avvisi per la sicurezza della navigazione
  { id: 'debris', it: 'container o tronco alla deriva', en: 'floating container or log adrift', type: 'securite' },
  { id: 'mark', it: 'segnale o boa spento o fuori posto', en: 'navigation mark unlit or out of position', type: 'securite' },
  { id: 'derelict', it: 'barca abbandonata alla deriva', en: 'abandoned boat adrift', type: 'securite' },
  { id: 'nets', it: 'reti o attrezzi da pesca in mare', en: 'fishing nets or gear in the water', type: 'securite' },
  { id: 'shoal', it: 'secca o scoglio non segnalato', en: 'uncharted shoal or rock', type: 'securite' },
  { id: 'restricted', it: 'navighiamo con manovrabilità limitata', en: 'restricted in our ability to manoeuvre', type: 'securite' },
  { id: 'other', it: '', en: '', type: null }, // testo libero, vale per tutti
]
const naturesOf = (type) => NATURES.filter((n) => n.type === type)

// Frasi pronte da aggiungere al testo, per tipo di chiamata (una riga ciascuna)
const EXTRAS = {
  mayday: [
    { id: 'raft', it: 'abbandoniamo la barca sulla zattera', en: 'abandoning to the liferaft' },
    { id: 'jackets', it: 'tutti con il giubbotto salvagente', en: 'all wearing lifejackets' },
    { id: 'epirb', it: 'EPIRB attivato', en: 'EPIRB activated' },
    { id: 'plb', it: 'PLB attivato', en: 'PLB activated' },
    { id: 'flares', it: 'abbiamo razzi, li accendiamo quando vi vediamo', en: 'we have flares, will fire when we see you' },
    { id: 'drift', it: 'deriviamo verso la costa', en: 'drifting towards the shore' },
    { id: 'injured', it: 'ci sono feriti a bordo', en: 'injured persons on board' },
    { id: 'portable', it: 'teniamo il VHF portatile sul canale 16', en: 'keeping handheld VHF on channel 16' },
  ],
  panpan: [
    { id: 'anchored', it: "siamo all'ancora, per ora in sicurezza", en: 'at anchor, safe for now' },
    { id: 'drift', it: 'deriviamo verso la costa', en: 'drifting towards the shore' },
    { id: 'weather', it: 'vento forte e mare formato', en: 'strong wind and rough sea' },
    { id: 'tow', it: 'chiediamo un rimorchio fino al porto più vicino', en: 'requesting a tow to the nearest port' },
    { id: 'noinjured', it: 'nessun ferito a bordo', en: 'no injuries on board' },
  ],
  medico: [
    { id: 'conscious', it: 'il paziente è cosciente e respira', en: 'patient is conscious and breathing' },
    { id: 'tourniquet', it: 'emorragia fermata con un laccio', en: 'bleeding stopped with a tourniquet' },
    { id: 'evac', it: 'chiediamo un trasbordo o evacuazione', en: 'requesting transfer or evacuation' },
    { id: 'hours', it: 'siamo a circa due ore dal porto', en: 'about two hours from port' },
    { id: 'cirm', it: 'siamo già in contatto con il CIRM', en: 'already in contact with CIRM' },
  ],
  securite: [
    { id: 'big', it: 'ostacolo grande, poco visibile di notte', en: 'large obstacle, hard to see at night' },
    { id: 'distance', it: 'mantenersi a distanza, circa mezzo miglio', en: 'keep clear by about half a mile' },
    { id: 'unlit', it: 'segnale spento da ieri sera', en: 'mark unlit since last night' },
  ],
}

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
  const base = { type: 'mayday', nature: 'fire', other: '', aboard: '', extra: '', extras: [], lang: 'it' }
  let d = base
  try {
    d = { ...base, ...JSON.parse(localStorage.getItem(DRAFT_KEY)) }
  } catch {
    // bozza illeggibile: si riparte
  }
  // voce di una versione precedente o di un altro tipo: la prima del tipo
  if (!TYPES.some((t) => t.id === d.type)) d.type = 'mayday'
  if (d.nature !== 'other' && !naturesOf(d.type).some((n) => n.id === d.nature)) d.nature = naturesOf(d.type)[0].id
  return d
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
    const spoken = `${digits(String(deg).padStart(isLat ? 2 : 3, '0'), it)} ${it ? 'gradi' : 'degrees'}, ${digits(mi.padStart(2, '0'), it)} ${it ? 'virgola' : 'decimal'} ${digits(md, it)} ${it ? 'primi' : 'minutes'} ${hemi}`
    const written = `${String(deg).padStart(isLat ? 2 : 3, '0')}° ${mi.padStart(2, '0')}${it ? ',' : '.'}${md}' ${hemi[0] === 'O' ? 'W' : hemi[0]}`
    return { spoken, written }
  }
  const a = part(lat, true)
  const b = part(lon, false)
  return { lat: a.spoken, lon: b.spoken, written: `${a.written}  ${b.written}` }
}

/*
 * Testo da leggere, una voce per riga: [{ k: etichetta, t: testo }].
 * MAYDAY (schema GMDSS): chiamata (MAYDAY ×3, QUI nome ×3, nominativo,
 * MMSI), poi il messaggio (MAYDAY, nome, nominativo e MMSI di nuovo,
 * posizione, pericolo, assistenza, altre informazioni), PASSO.
 * PAN PAN e SÉCURITÉ: a tutte le stazioni, chi siamo, e il messaggio.
 */
export function script({ type, nature, other, aboard, extra, extras = [], lang }, boat, pos, tr = {}) {
  const it = lang === 'it'
  const name = (boat.vesselName || (it ? 'nome della barca' : 'vessel name')).toUpperCase()
  const kind = it ? 'barca a vela' : 'sailing yacht'
  const cs = boat.callSign ? `${it ? 'nominativo' : 'call sign'} ${spell(boat.callSign, it)}`.toUpperCase() : null
  const mmsi = boat.mmsi ? `MMSI ${digits(boat.mmsi, it)}` : null
  const n = NATURES.find((x) => x.id === nature) || naturesOf(type)[0] || NATURES[0]
  // testo scritto a mano: in inglese, la sua traduzione se c'è
  const own = (src, en) => (it ? src : en || src)
  const what = (nature === 'other' ? own(other, tr.other) : it ? n.it : n.en) || (it ? '(natura del pericolo)' : '(nature of distress)')
  const signal = type === 'mayday' ? 'MAYDAY' : type === 'medico' ? 'PAN PAN MEDICO' : type === 'securite' ? 'SÉCURITÉ' : 'PAN PAN'
  const posWord = type === 'securite' ? (it ? 'IN POSIZIONE' : 'IN POSITION') : it ? 'POSIZIONE' : 'MY POSITION'
  const position = pos
    ? [
        { k: 'Posizione', t: `${posWord} ${pos.lat}`, spoken: true, b: true },
        { k: '', t: pos.lon, spoken: true, b: true },
      ]
    : [{ k: 'Posizione', b: true, t: it ? `${posWord}: (GPS non disponibile: dove si è, rilevamento e distanza da un punto noto)` : `${posWord}: (no GPS: bearing and distance from a known point)`, spoken: true }]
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
  // Lunghezza a parole come si dice: 12 metri e 50 (non cifra per cifra)
  const loaM = Number(boat.loaM)
  const loa = loaM
    ? (() => {
        const m = Math.floor(loaM)
        const cm = Math.round((loaM - m) * 100)
        if (!cm) return `${m} ${it ? 'metri' : 'metres'}`
        return it ? `${m} metri e ${String(cm).padStart(2, '0')}` : `${m} point ${String(cm).replace(/0$/, '')} metres`
      })()
    : null
  // Descrizione scritta dall'utente, nella lingua del testo; sennò modello e lunghezza
  const ownDesc = (it ? boat.rescueDescription : boat.rescueDescriptionEn)?.trim()
  const desc = ownDesc || [boat.name, loa].filter(Boolean).join(', ')
  const chosen = (EXTRAS[type] || []).filter((x) => extras.includes(x.id)).map((x) => ({ k: 'Altro', t: it ? x.it : x.en, plain: true }))
  const allStations = { k: 'A chi', b: true, t: it ? 'A TUTTE LE STAZIONI, A TUTTE LE STAZIONI, A TUTTE LE STAZIONI' : 'ALL STATIONS ALL STATIONS ALL STATIONS' }
  const whoAreWe = [
    { k: 'Nome', t: `${it ? 'QUI' : 'THIS IS'} ${kind} ${name} ${name} ${name}`, b: true },
    cs && { k: 'Nominativo', t: cs, b: true },
    mmsi && { k: 'MMSI', t: mmsi, b: true },
  ]
  let items
  if (type === 'securite') {
    items = [
      { k: 'Chiamata', t: `${signal} ${signal} ${signal}`, b: true },
      allStations,
      ...whoAreWe,
      { k: 'Avviso', t: what.toUpperCase(), alert: true },
      ...position,
      ...chosen,
      extra?.trim() && { k: 'Altro', t: own(extra.trim(), tr.extra) },
      { k: 'Fine', t: it ? 'PASSO E CHIUDO' : 'OUT', b: true },
    ]
  } else {
    items = [{ k: 'Chiamata', t: `${signal} ${signal} ${signal}`, b: true }]
    if (type === 'mayday') {
      items.push(...whoAreWe)
      // il messaggio: MAYDAY, e di nuovo nome, nominativo e MMSI
      items.push({ k: 'Messaggio', t: 'MAYDAY', b: true }, { k: 'Nome', t: name, b: true }, cs && { k: 'Nominativo', t: cs, b: true }, mmsi && { k: 'MMSI', t: mmsi, b: true })
    } else {
      items.push(allStations, ...whoAreWe)
    }
    items.push(
      ...position,
      { k: 'Motivo', t: what.toUpperCase(), alert: true },
      { k: 'Richiesta', t: help },
      aboard && { k: 'A bordo', t: it ? `${aboard} persone a bordo` : `${aboard} persons on board` },
      // modello e lunghezza come si dicono (Dufour 41, 12 metri e 50): niente cifre staccate
      desc && { k: 'Barca', t: desc, plain: true },
      ...chosen,
      extra?.trim() && { k: 'Altro', t: own(extra.trim(), tr.extra) },
      { k: 'Fine', t: it ? 'PASSO' : 'OVER', b: true }
    )
  }
  // tutti i numeri a cifre, come si dicono in radio (la posizione lo è già)
  return items.filter(Boolean).map((l) => (l.spoken || l.plain ? l : { ...l, t: sayNumbers(l.t, it) }))
}

/*
 * Traduzione in inglese di quello che si scrive in italiano (motivo e altre
 * informazioni), per il testo in inglese. Prima il traduttore del browser,
 * se c'è (sul dispositivo); sennò MyMemory (Translated, servizio gratuito,
 * serve la rete). Risultati ricordati: la stessa frase non si ritraduce.
 */
const TR_KEY = 'timone.tr'
const trCache = (() => {
  try {
    return new Map(JSON.parse(localStorage.getItem(TR_KEY)) || [])
  } catch {
    return new Map()
  }
})()
function remember(src, out) {
  trCache.set(src, out)
  try {
    localStorage.setItem(TR_KEY, JSON.stringify([...trCache].slice(-200)))
  } catch {
    // niente
  }
}
async function translateItEn(text) {
  if (trCache.has(text)) return trCache.get(text)
  let out = null
  // Il traduttore del browser solo se è già pronto sul dispositivo, e mai
  // ad aspettarlo: in alcuni browser resta appeso senza rispondere
  const within = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('tempo scaduto')), ms))])
  try {
    if (typeof Translator !== 'undefined') {
      const langs = { sourceLanguage: 'it', targetLanguage: 'en' }
      if ((await within(Translator.availability(langs), 1500)) === 'available') {
        const tr = await within(Translator.create(langs), 2000)
        out = await within(tr.translate(text), 3000)
      }
    }
  } catch {
    out = null
  }
  if (!out) {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 8000)
    try {
      const res = await fetch(`https://api.mymemory.translated.net/get?langpair=it|en&q=${encodeURIComponent(text)}`, { signal: ctrl.signal, credentials: 'omit' })
      const j = await res.json()
      if (j?.responseStatus === 200 && j.responseData?.translatedText) out = j.responseData.translatedText
    } finally {
      clearTimeout(t)
    }
  }
  if (!out) throw new Error('traduzione non disponibile')
  remember(text, out)
  return out
}

// { text, status: 'busy' | 'ok' | 'error' } per il testo, solo quando serve
function useEnglish(text, on) {
  const [state, setState] = useState({ src: '', text: '', status: 'ok' })
  useEffect(() => {
    const src = (text || '').trim()
    if (!on || !src) return undefined
    if (trCache.has(src)) {
      setState({ src, text: trCache.get(src), status: 'ok' })
      return undefined
    }
    setState({ src, text: '', status: 'busy' })
    let alive = true
    const t = setTimeout(() => {
      translateItEn(src)
        .then((out) => alive && setState({ src, text: out, status: 'ok' }))
        .catch(() => alive && setState({ src, text: '', status: 'error' }))
    }, 700)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [text, on])
  const src = (text || '').trim()
  if (!on || !src) return null
  return state.src === src ? state : { src, text: '', status: 'busy' }
}

function TrNote({ tr }) {
  if (!tr) return null
  return (
    <div className="text-[calc(10px*var(--fs))] leading-snug">
      {tr.status === 'busy' && <span className="text-fog">Traduco in inglese…</span>}
      {tr.status === 'ok' && (
        <span className="text-fog">
          In inglese: <span className="text-paper">{tr.text}</span>
        </span>
      )}
      {tr.status === 'error' && <span className="text-warn">Traduzione non riuscita (serve la rete): scrivi in inglese</span>}
    </div>
  )
}

let lastPreset = null
export function DistressPanel({ geo, mob, onMedical, preset }) {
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
  // Scelta dalla guida rapida: il tipo di chiamata e la sua prima voce
  // (una volta sola: tornando sulla scheda non si cancella la scelta fatta dopo)
  useEffect(() => {
    if (!preset || preset === lastPreset) return
    lastPreset = preset
    set({ type: preset.type, nature: naturesOf(preset.type)[0].id })
  }, [preset]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mob) set({ type: 'mayday', nature: 'mob' })
  }, [mob?.ts]) // eslint-disable-line react-hooks/exhaustive-deps

  const gps = geo.lat != null && !geo.error
  const pos = gps ? spokenPos(geo.lat, geo.lon, d.lang) : null
  // In inglese, quello che si scrive in italiano si traduce
  const en = d.lang === 'en'
  const trOther = useEnglish(d.nature === 'other' ? d.other : '', en)
  const trExtra = useEnglish(d.extra, en)
  const lines = script(d, boat, pos, { other: trOther?.status === 'ok' ? trOther.text : null, extra: trExtra?.status === 'ok' ? trExtra.text : null })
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
              // Si tiene la voce se è dello stesso tipo, sennò la prima del tipo
              const keep = d.nature === 'other' || naturesOf(t.id).some((n) => n.id === d.nature)
              set({ type: t.id, nature: keep ? d.nature : naturesOf(t.id)[0].id })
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
        {naturesOf(d.type).map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => set({ nature: n.id })}
            className={`${btn} px-1 text-[calc(10px*var(--fs))] ${d.nature === n.id ? 'border-phos bg-phos/15 text-phos' : 'border-line text-paper'}`}
          >
            {n.it}
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
        Altro: scrivi tu cosa succede
        <input
          className={`${input} ${d.nature === 'other' ? 'border-phos' : ''}`}
          value={d.other}
          onFocus={() => d.other.trim() && set({ nature: 'other' })}
          onChange={(e) => set({ other: e.target.value, nature: e.target.value ? 'other' : naturesOf(d.type)[0].id })}
        />
      </label>
      {d.nature === 'other' && <TrNote tr={trOther} />}
      <div className="label pt-1">Da aggiungere al testo</div>
      <div className="grid grid-cols-3 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
          Persone a bordo
          <input className={input} inputMode="numeric" value={d.aboard} onChange={(e) => set({ aboard: e.target.value })} />
        </label>
        <label className="col-span-2 flex flex-col gap-0.5 text-[calc(10px*var(--fs))] text-fog">
          Altre informazioni
          <input className={input} placeholder="scrivi tu, o tocca una frase qui sotto" value={d.extra} onChange={(e) => set({ extra: e.target.value })} />
        </label>
      </div>
      <TrNote tr={trExtra} />
      {/* Frasi pronte: un tocco le aggiunge al testo, un altro le toglie */}
      <div className="flex flex-wrap gap-1.5">
        {(EXTRAS[d.type] || []).map((x) => {
          const on = (d.extras || []).includes(x.id)
          return (
            <button
              key={x.id}
              type="button"
              onClick={() => set({ extras: on ? d.extras.filter((id) => id !== x.id) : [...(d.extras || []), x.id] })}
              className={`touch rounded-full border px-2.5 py-1.5 text-left text-[calc(10px*var(--fs))] ${on ? 'border-phos bg-phos/15 text-phos' : 'border-line text-paper'}`}
            >
              {on ? '✓ ' : '+ '}
              {d.lang === 'it' ? x.it : x.en}
            </button>
          )
        })}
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
        {/* una voce per riga: si legge al microfono una riga alla volta */}
        <div className="flex flex-col gap-1">
          {lines.map((l, i) => (
            <div
              key={i}
              className={
                l.alert
                  ? '-mx-1.5 rounded bg-danger px-1.5 py-0.5 font-extrabold text-white'
                  : `${i === 0 ? 'text-danger' : ''} ${l.b ? 'font-extrabold' : 'font-normal'}`
              }
            >
              {l.t}
            </div>
          ))}
        </div>
      </div>
      {pos && <div className="font-mono text-[calc(11px*var(--fs))] text-fog">Posizione in cifre: {pos.written}</div>}
      {!gps && <div className="text-[calc(10px*var(--fs))] text-warn">GPS non disponibile: la posizione non è nel testo.</div>}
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
  const [preset, setPreset] = useState(null)
  const go = (type) => {
    setPreset((p) => ({ type, n: (p?.n || 0) + 1 }))
    choose('sos')
  }
  // Guida rapida: chi chiamare per un problema di salute
  const guide = [
    ['NON URGENTE', 'febbre, ferita da medicare, dolore, dubbi su un farmaco: CIRM, per telefono o mail', 'text-phos', () => choose('cirm')],
    ['URGENTE', 'serve aiuto per arrivare a terra o un trasbordo: PAN PAN MEDICO sul 16 o 1530', 'text-warn', () => go('medico')],
    ['PERICOLO DI VITA', 'non respira, ha perso conoscenza, emorragia che non si ferma: MAYDAY', 'text-danger', () => go('mayday')],
  ]
  return (
    <div>
      <div className="flex flex-col gap-1 border-b border-line px-3 py-2">
        <div className="label">Problema di salute: chi chiamare</div>
        {guide.map(([label, text, color, onClick]) => (
          <button key={label} type="button" onClick={onClick} className="flex items-start gap-2 rounded-md px-1 py-1 text-left active:bg-raised">
            <span className={`w-[calc(92px*var(--fs))] flex-none text-[calc(10px*var(--fs))] font-bold ${color}`}>{label}</span>
            <span className="min-w-0 flex-1 text-[calc(10px*var(--fs))] leading-snug text-paper">{text}</span>
          </button>
        ))}
        <div className="text-[calc(9px*var(--fs))] leading-snug text-fog">
          Se serve, il medico del CIRM attiva lui la Guardia Costiera. Senza campo, il CIRM si raggiunge via radio dalle stazioni
          costiere chiedendo MEDRAD.
        </div>
      </div>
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
      {tab === 'sos' ? <DistressPanel geo={geo} mob={mob} preset={preset} onMedical={() => choose('cirm')} /> : <CirmPanel geo={geo} route={route} onSos={() => choose('sos')} />}
    </div>
  )
}
