import { useState } from 'react'
import {
  Check,
  Download,
  FolderOpen,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Undo2,
  Zap,
  Waves,
  Shield,
  Sparkles,
  AlertTriangle,
  Anchor,
  Route,
  CloudDownload,
  X,
  Navigation,
} from 'lucide-react'
import { useAppFields, useAppStore } from '../../store/useAppStore.js'
import { formatDeg, metersToNm } from '../../lib/geo.js'
import { downloadFile, etaTimes, routeToGPX } from '../../lib/route.js'
import { formatDepth } from './DepthHover.jsx'
import { ampRuleFor, zoneLetter, zoneSummary } from '../../lib/ampRules.js'

const fmtTime = (ms) =>
  new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
const fmtDayTime = (ms) =>
  new Date(ms).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })
const fmtDuration = (ms) => {
  const mins = Math.round(ms / 60000)
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`
}

// Descrizione del pericolo peggiore di una tratta (checkLeg)
function hazardText(result, minDepth) {
  if (result.hazards.some((h) => h.kind === 'land')) return 'Passa sulla terra'
  const stuck = result.hazards.find((h) => h.endpoint)
  if (stuck) return `Waypoint in zona vietata (${stuck.name}): spostalo fuori`
  const nogo = result.hazards.find((h) => h.kind === 'nogo')
  if (nogo) return `Entra in zona vietata: ${nogo.name}`
  const danger = result.hazards.find((h) => h.kind === 'danger')
  if (danger) return `Passa su ${danger.name}${danger.depth != null ? ` (${formatDepth(danger.depth)} m)` : ''}, dalla carta`
  const shallow = result.hazards.filter((h) => h.kind === 'shallow' && h.depth != null)
  if (shallow.length) {
    const worst = shallow.reduce((m, h) => (h.depth < m.depth ? h : m))
    // Carta TIMONE: si sa la fascia (fondale fino a…), non il punto esatto
    if (worst.atMost) return `Fondale fino a ${formatDepth(worst.depth)} m sulla carta (minimo ${formatDepth(minDepth)} m)`
    // EMODnet (celle da ~115 m) sotto costa mescola scogli e mare: va verificato
    const estimated = worst.source === 'EMODnet' ? ', stimato: verifica a vista' : ''
    return `Fondale ${formatDepth(worst.depth)} m (minimo ${formatDepth(minDepth)} m${estimated})`
  }
  if (result.hazards.some((h) => h.kind === 'shallow')) return 'Bassi fondali'
  const near = result.hazards.filter((h) => h.kind === 'near')
  if (near.length) {
    const closest = near.reduce((m, h) => (h.depth < m.depth ? h : m))
    const what = closest.name === 'band' ? 'dentro la fascia balneare di' : 'più vicino del margine di'
    return `Passa a ${Math.round(closest.depth)} m da costa, bassi o scogli: ${what} ${closest.marginM} m`
  }
  return 'Pericoli sulla tratta'
}

const FIX_MESSAGES = {
  none: 'Nessun passaggio sicuro qui vicino: sposta i waypoint',
  error: 'Costa o fondali non disponibili ora: riprova',
}

// Si naviga con regole (velocità, ancoraggio, pesca): solo avviso, con la
// sintesi del regolamento per ogni zona attraversata quando l'app ce l'ha
function ParksNotice({ parks, className = '' }) {
  if (!parks?.length) return null
  return (
    <div className={`flex items-start gap-2 px-3 text-[calc(10px*var(--fs))] text-info ${className}`}>
      <Shield size={12} className="mt-px flex-none" />
      <span className="min-w-0 flex-1">
        {parks.map((p) => {
          const rule = ampRuleFor(p.name)
          const zones = p.zones.map((z) => ({ z, summary: zoneSummary(rule, zoneLetter(z)) }))
          return (
            <span key={p.name} className="block">
              {rule ? rule.name : p.name}
              {zones.length > 0 && !zones.some((x) => x.summary) && ` (${p.zones.join(', ')})`}
              {zones
                .filter((x) => x.summary)
                .map((x) => (
                  <span key={x.z} className="block pl-2 text-fog">
                    {x.z}: {x.summary}
                  </span>
                ))}
              {!rule && <span className="text-fog"> · verifica le regole</span>}
            </span>
          )
        })}
      </span>
    </div>
  )
}

// Waypoint dentro la fascia dalla costa: in stagione balneare non si ancora
function BandNotice({ waypoints }) {
  if (!waypoints?.length) return null
  return (
    <div className="flex items-start gap-2 border-b border-line px-3 py-1.5 text-[calc(10px*var(--fs))]">
      <Anchor size={12} className="mt-px flex-none text-danger" />
      <span className="min-w-0 flex-1">
        {waypoints.map((w) => (
          <span key={w.id} className={`block ${w.warn ? 'text-danger' : 'text-fog'}`}>
            {w.name}: {w.text}
            <span className="block text-[calc(9px*var(--fs))] text-fog-dim">{w.detail}</span>
          </span>
        ))}
      </span>
    </div>
  )
}

// Poligoni di tiro ed esercitazioni: attivi solo alle date degli avvisi
function MilitaryNotice({ names, className = '' }) {
  if (!names?.length) return null
  return (
    <div className={`flex items-center gap-2 px-3 text-[calc(10px*var(--fs))] text-warn ${className}`}>
      <AlertTriangle size={12} className="flex-none" />
      <span className="min-w-0 flex-1">
        Zona militare: {names.join(' · ')}. Vietata durante le esercitazioni: verifica gli avvisi ai naviganti
      </span>
    </div>
  )
}

// Ordinanze recenti delle Capitanerie vicino al percorso
function OrdinanceNotice({ ordinances, className = '' }) {
  if (!ordinances?.length) return null
  return (
    <div className={`flex items-start gap-2 px-3 text-[calc(10px*var(--fs))] ${className}`}>
      <AlertTriangle size={12} className="mt-px flex-none text-warn" />
      <span className="min-w-0 flex-1">
        {ordinances.map((o) => (
          <a
            key={o.id}
            href={o.url || undefined}
            target="_blank"
            rel="noopener noreferrer"
            className={`block leading-tight ${o.military ? 'text-danger' : 'text-warn'}`}
          >
            Ord. {o.n}: {o.title.length > 80 ? `${o.title.slice(0, 80)}…` : o.title}
            <span className="block text-[calc(9px*var(--fs))] text-fog-dim">{o.office}</span>
          </a>
        ))}
      </span>
    </div>
  )
}

const isSevere = (h) => h.kind === 'land' || h.kind === 'nogo' || h.kind === 'danger'
// Waypoint dentro una zona vietata: l'aggiramento non può rimediare
const isStuck = (result) => result.hazards.some((h) => h.endpoint)

// Avviso sotto una tratta con terra, zone vietate o bassi fondali, e pulsante
// per aggirarli; sotto, le aree protette attraversate
function LegHazard({ result, minDepth, onFix }) {
  const [busy, setBusy] = useState(null) // testo dell'avanzamento mentre calcola
  const [outcome, setOutcome] = useState(null) // 'none' | 'error'
  if (!result) return null
  const parks = (
    <>
      <ParksNotice parks={result.protected} className="pb-1.5" />
      <MilitaryNotice names={result.military} className="pb-1.5" />
    </>
  )
  if (result.ok) return parks
  const land = result.hazards.some(isSevere)
  return (
    <>
      <div className={`flex items-center gap-2 px-3 pb-1.5 text-[calc(10px*var(--fs))] ${land ? 'text-danger' : 'text-warn'}`}>
        <AlertTriangle size={12} className="flex-none" />
        <span className="min-w-0 flex-1">
          {busy ? `Calcolo aggiramento… ${busy}` : FIX_MESSAGES[outcome] || hazardText(result, minDepth)}
        </span>
        {!isStuck(result) && (
          <button
            type="button"
            disabled={!!busy}
            onClick={async () => {
              setBusy('…')
              setOutcome(null)
              try {
                const r = await onFix((text) => setBusy(text))
                setOutcome(FIX_MESSAGES[r] ? r : null)
              } finally {
                setBusy(null)
              }
            }}
            className="flex-none rounded border border-line bg-surface px-2 py-1 font-semibold tracking-widest text-paper hover:bg-raised disabled:opacity-50"
          >
            {busy ? '…' : 'AGGIRA'}
          </button>
        )}
      </div>
      {parks}
    </>
  )
}

// Riepilogo dei pericoli della rotta con "aggira tutto"
const fmtMb = (bytes) => `${(bytes / 1e6).toLocaleString('it-IT', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`

// Carta per l'offline lungo la rotta: stato, avanzamento, scarica/aggiorna
function OfflineBox({ offline }) {
  if (!offline?.available) return null
  const { status, progress, info, error } = offline
  const btn = 'flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest'
  return (
    <div className="border-b border-line px-3 py-2">
      <div className="flex items-center gap-2">
        <CloudDownload size={14} className={status === 'done' || status === 'covered' || info ? 'text-phos' : 'text-fog'} />
        <span className="label">Carta offline</span>
        <span className="ml-auto flex gap-1.5">
          {status === 'running' ? (
            <button type="button" onClick={offline.cancel} className={`${btn} border-line text-fog`}>
              <X size={12} /> ANNULLA
            </button>
          ) : (
            <button type="button" onClick={offline.start} className={`${btn} border-phos bg-phos/10 text-phos`}>
              {info ? 'AGGIORNA' : status === 'covered' ? 'SCARICA COMUNQUE' : 'SCARICA'}
            </button>
          )}
        </span>
      </div>
      {status === 'running' && progress && (
        <div className="pt-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-line">
            <div className="h-full bg-phos transition-all" style={{ width: `${progress.total ? (100 * progress.done) / progress.total : 0}%` }} />
          </div>
          <div className="pt-1 text-[calc(10px*var(--fs))] text-fog tabular-nums">
            {progress.total ? `${Math.round((100 * progress.done) / progress.total)}%` : 'preparo…'} · {fmtMb(progress.bytes)} · un miglio per lato
          </div>
        </div>
      )}
      {status !== 'running' && info && (
        <div className="pt-1 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
          Scaricata il {new Date(info.at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {fmtMb(info.bytes)}
          {info.failed > 0 && <span className="text-warn"> · {info.failed} pezzi non scaricati: riprova con AGGIORNA</span>}
        </div>
      )}
      {status === 'error' && <div className="pt-1 text-[calc(10px*var(--fs))] text-danger">Errore: {error}</div>}
      {status === 'covered' && (
        <div className="pt-1 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
          Già dentro le zone scaricate in dettaglio: c'è anche offline, niente da scaricare.
        </div>
      )}
      {status === 'idle' && !info && (
        <div className="pt-1 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
          Si scarica da sola con la rete: segnalamenti, isobate, profondità e costa per un miglio attorno alla rotta.
        </div>
      )}
    </div>
  )
}

function RouteHazards({ route }) {
  const [busy, setBusy] = useState(null) // testo dell'avanzamento mentre calcola
  const [failed, setFailed] = useState(0) // tratte senza passaggio all'ultimo tentativo
  const bad = (route.hazards || []).map((r, i) => (r && !r.ok ? i : -1)).filter((i) => i >= 0)
  // Aree protette di tutta la rotta, zone unite
  const parks = new Map()
  for (const r of route.hazards || []) {
    for (const p of r?.protected || []) parks.set(p.name, [...new Set([...(parks.get(p.name) || []), ...p.zones])])
  }
  const military = new Set((route.hazards || []).flatMap((r) => r?.military || []))
  const ordinances = new Map((route.hazards || []).flatMap((r) => r?.ordinances || []).map((o) => [o.id, o]))
  const parksRow = (
    <>
      <ParksNotice parks={[...parks].map(([name, zones]) => ({ name, zones }))} className="border-b border-line py-1.5" />
      <MilitaryNotice names={[...military]} className="border-b border-line py-1.5" />
      <OrdinanceNotice ordinances={[...ordinances.values()]} className="border-b border-line py-1.5" />
      <BandNotice waypoints={route.bandWaypoints} />
    </>
  )
  const narrow = route.narrowNote != null && (
    <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[calc(10px*var(--fs))] text-warn">
      <AlertTriangle size={12} className="flex-none" />
      <span className="min-w-0 flex-1">Passaggio stretto: per passare il margine è sceso a {route.narrowNote} m (impostato {route.clearanceM} m)</span>
    </div>
  )
  if (busy || route.autoBusy) {
    return (
      <div className="border-b border-line px-3 py-1.5 text-[calc(10px*var(--fs))] text-fog">
        {route.autoBusy ? 'Aggiro in automatico…' : 'Calcolo aggiramento…'} {busy || route.autoBusy}
      </div>
    )
  }
  if (route.checkingHazards && !bad.length) {
    return <div className="border-b border-line px-3 py-1.5 text-[calc(10px*var(--fs))] text-fog">Controllo fondali, scogli, costa e aree protette…</div>
  }
  if (!bad.length) {
    return (
      <>
        {narrow}
        {parksRow}
      </>
    )
  }
  const kinds = new Set(bad.flatMap((i) => route.hazards[i].hazards.map((h) => h.kind)))
  const land = kinds.has('land') || kinds.has('nogo') || kinds.has('danger')
  const what = [
    kinds.has('land') && 'terra',
    kinds.has('nogo') && 'zone vietate',
    kinds.has('danger') && 'scogli o relitti',
    kinds.has('shallow') && `fondali sotto ${formatDepth(route.minDepth)} m`,
    kinds.has('near') && `meno di ${route.clearanceM} m da costa o bassi`,
  ].filter(Boolean)
  return (
    <>
      <div className={`flex items-center gap-2 border-b border-line px-3 py-2 ${land ? 'bg-danger/10' : 'bg-warn/10'}`}>
        <AlertTriangle size={14} className={land ? 'text-danger' : 'text-warn'} />
        <span className={`min-w-0 flex-1 text-[calc(10px*var(--fs))] ${land ? 'text-danger' : 'text-warn'}`}>
          {bad.length === 1 ? '1 tratta' : `${bad.length} tratte`} su {what.join(', ').replace(/, ([^,]*)$/, ' o $1')}
          {failed > 0 && ` · ${failed} senza passaggio: sposta i waypoint`}
        </span>
        <button
          type="button"
          onClick={async () => {
            let none = bad.filter((i) => isStuck(route.hazards[i])).length
            try {
              // Dall'ultima alla prima: i waypoint inseriti non spostano le tratte precedenti
              const todo = bad.filter((i) => !isStuck(route.hazards[i])).reverse()
              for (const [n, i] of todo.entries()) {
                setBusy(`tratta ${n + 1}/${todo.length}`)
                const r = await route.fixLeg(i, (text) => setBusy(`tratta ${n + 1}/${todo.length}: ${text}`))
                if (r === 'none' || r === 'error') none++
              }
            } finally {
              setFailed(none)
              setBusy(null)
            }
          }}
          className="flex flex-none items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-paper hover:bg-raised"
        >
          <Route size={11} />
          AGGIRA TUTTO
        </button>
      </div>
      {narrow}
      {parksRow}
    </>
  )
}

const ROUTE_TYPES = [
  { key: 'fastest', label: 'VELOCE', icon: Zap, color: '#C77DFF', desc: 'Min tempo, max 35kn vento' },
  { key: 'comfortable', label: 'COMODA', icon: Waves, color: '#4A9EFF', desc: 'Meno bolina e mare formato, max onda 1,5 m e vento 22 kn' },
  { key: 'safest', label: 'SICURA', icon: Shield, color: '#F5A623', desc: 'Evita vento e onda, max onda 1 m e vento 18 kn' },
]

function BigButton({ onClick, disabled, danger, children, primary }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`touch flex w-full items-center justify-center gap-2 rounded-md border py-3 text-xs font-semibold tracking-[0.2em] transition-all ${
        danger
          ? 'border-danger/50 bg-danger/15 text-danger'
          : disabled
            ? 'border-line text-fog opacity-50'
            : primary
              ? 'border-phos bg-phos/15 text-phos hover:bg-phos/25'
              : 'border-line bg-surface text-paper hover:bg-raised'
      }`}
    >
      {children}
    </button>
  )
}

function SavedRoutes() {
  const { savedRoutes, deleteSavedRoute, setRouteDraft, setRouteEditing, setRouteNavigating, setActiveWaypointIdx } = useAppFields('savedRoutes', 'deleteSavedRoute', 'setRouteDraft', 'setRouteEditing', 'setRouteNavigating', 'setActiveWaypointIdx')
  if (!savedRoutes?.length) return null
  const loadRoute = (r) => {
    setRouteDraft({ name: r.name, waypoints: r.waypoints })
    setRouteEditing(false)
    setRouteNavigating(false)
    setActiveWaypointIdx(1)
  }
  return (
    <div className="border-t border-line">
      <div className="label px-3 py-2">Le mie rotte</div>
      {savedRoutes.map((r) => (
        <div
          key={r.id}
          className="flex items-center gap-1 border-b border-line px-3 py-1.5"
        >
          <button
            type="button"
            onClick={() => loadRoute(r)}
            className="min-w-0 flex-1 text-left hover:opacity-70"
          >
            <div className="truncate text-xs font-semibold text-paper">{r.name}</div>
            <div className="text-[calc(10px*var(--fs))] text-fog">
              {r.waypoints.length} WP ·{' '}
              {new Date(r.createdAt).toLocaleDateString('it-IT')}
            </div>
          </button>
          <button
            type="button"
            title="Carica"
            onClick={() => loadRoute(r)}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-md border border-line text-phos hover:bg-raised"
          >
            <FolderOpen size={14} />
          </button>
          <button
            type="button"
            title="Elimina"
            onClick={() => deleteSavedRoute(r.id)}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-md border border-line text-danger hover:bg-raised"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}

// Propulsione per il weather routing: si sceglie qui, rotta per rotta
const PROPULSION = [
  { key: 'sail', label: 'VELA', hint: 'Polari, vento, onda e corrente. Motore solo senza vento.' },
  { key: 'hybrid', label: 'VELA E MOTORE', hint: 'A vela; a motore quando verso la rotta si andrebbe più piano della soglia.' },
  { key: 'motor', label: 'MOTORE', hint: "Velocità del motore, frenata dall'onda, più la corrente. Il vento conta solo come limite di sicurezza." },
]

// Impostazioni del calcolo accanto al calcolo: propulsione, soglia del motore,
// riepilogo della barca (si cambia in Impostazioni) e dati meteo disponibili
function RoutingSetup({ gribStatus }) {
  const boat = useAppStore((s) => s.boat)
  const setBoat = useAppStore((s) => s.setBoat)
  const openBoatSettings = () => {
    useAppStore.getState().setSettingsOpen(true)
    setTimeout(() => document.getElementById('settings-boat')?.scrollIntoView({ block: 'start' }), 150)
  }
  const draft = boat.draftM ?? 1.9
  const margin = boat.safetyMarginM ?? 1
  const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="mb-2 space-y-1.5">
      <div className="grid grid-cols-3 gap-1.5">
        {PROPULSION.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setBoat({ propulsion: p.key })}
            className={`touch rounded-md border py-1.5 text-[calc(9px*var(--fs))] font-semibold tracking-wider ${
              boat.propulsion === p.key ? 'border-phos bg-phos/15 text-phos' : 'border-line bg-surface text-paper'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="text-[calc(9px*var(--fs))] leading-snug text-fog">{PROPULSION.find((p) => p.key === boat.propulsion)?.hint}</div>
      {boat.propulsion === 'hybrid' && (
        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap text-[calc(10px*var(--fs))] text-fog">Motore sotto i</span>
          <input
            type="range"
            min="2"
            max="6"
            step="0.5"
            value={boat.motorBelowKn}
            onChange={(e) => setBoat({ motorBelowKn: Number(e.target.value) })}
            className="flex-1"
          />
          <span className="whitespace-nowrap text-right font-mono text-xs font-bold text-paper">{boat.motorBelowKn.toFixed(1).replace('.', ',')} kn</span>
        </div>
      )}
      <button
        type="button"
        onClick={openBoatSettings}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-line bg-surface px-2 py-1.5 text-left text-[calc(10px*var(--fs))] text-fog hover:bg-raised"
      >
        <span className="min-w-0 truncate">
          {boat.name} · pescaggio {String(draft).replace('.', ',')} + {String(margin).replace('.', ',')} m · motore{' '}
          {String(boat.motoringSpeedKn).replace('.', ',')} kn
        </span>
        <span className="flex-none text-phos">Barca ›</span>
      </button>
      {gribStatus && (
        <div className="flex flex-wrap gap-x-3 text-[calc(9px*var(--fs))]">
          <span className={gribStatus.wind ? 'text-fog' : 'text-warn'}>
            Vento: {gribStatus.wind ? `${gribStatus.windPoints} punti · ${gribStatus.windHours} h` : 'non disponibile'}
          </span>
          <span className={gribStatus.current ? 'text-fog' : 'text-warn'}>
            Correnti: {gribStatus.current ? `${gribStatus.currentPoints} punti` : 'non disponibili'}
          </span>
          {gribStatus.updatedAt && <span className="text-fog-dim">aggiornato {hhmm(gribStatus.updatedAt)}</span>}
        </div>
      )}
    </div>
  )
}

// Ore alla partenza: scorciatoie o un numero a piacere. Con il vento o le correnti
// accesi anche il cursore del tempo va all'ora di partenza, così le frecce sulla
// carta sono quelle che la rotta incontrerà
const DEPART_MAX_H = 48 // le previsioni coprono 3 giorni da mezzanotte: 48 ore ci sono sempre
function DepartureChooser({ value, onChange }) {
  const [text, setText] = useState('')
  const choose = (h) => {
    onChange(h)
    const st = useAppStore.getState()
    if (st.layers.wind || st.layers.current) st.setTimeOffset(h)
  }
  const typed = (raw) => {
    setText(raw)
    const h = Number(raw.replace(',', '.'))
    if (raw.trim() !== '' && Number.isFinite(h) && h >= 0 && h <= DEPART_MAX_H) choose(h)
  }
  const presets = [
    [0, 'ORA'],
    [3, '+3H'],
    [6, '+6H'],
    [12, '+12H'],
  ]
  const when = new Date(Date.now() + value * 3600000)
  const today = new Date().toDateString() === when.toDateString()
  const tomorrow = new Date(Date.now() + 86400000).toDateString() === when.toDateString()
  const day = today ? 'oggi' : tomorrow ? 'domani' : when.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' })
  const hhmm = when.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1">
        {presets.map(([h, label]) => (
          <button
            key={h}
            type="button"
            onClick={() => {
              setText('')
              choose(h)
            }}
            className={`flex-1 rounded-md border py-2 text-[calc(10px*var(--fs))] font-semibold tracking-widest transition-all ${
              value === h ? 'border-phos bg-phos/10 text-phos' : 'border-line bg-surface text-fog hover:text-paper'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <span className="whitespace-nowrap text-[calc(10px*var(--fs))] text-fog">Tra</span>
        <input
          type="text"
          inputMode="decimal"
          value={text}
          placeholder={presets.some(([h]) => h === value) ? 'ore' : String(value).replace('.', ',')}
          onChange={(e) => typed(e.target.value)}
          className={`w-16 rounded-md border bg-surface px-2 py-1.5 text-center font-mono text-xs text-paper ${
            text && !presets.some(([h]) => h === value) ? 'border-phos' : 'border-line'
          }`}
        />
        <span className="whitespace-nowrap text-[calc(10px*var(--fs))] text-fog">ore</span>
        <span className="min-w-0 flex-1 truncate text-right text-[calc(10px*var(--fs))] text-paper">
          {value === 0 ? 'si parte ora' : `parti ${day} alle ${hhmm}`}
        </span>
      </div>
      {Number(text.replace(',', '.')) > DEPART_MAX_H ? (
        <div className="text-[calc(9px*var(--fs))] leading-snug text-warn">Al massimo {DEPART_MAX_H} ore: oltre le previsioni non bastano.</div>
      ) : (
        value > 0 && (
          <div className="text-[calc(9px*var(--fs))] leading-snug text-fog-dim">Rotta meteo e orari calcolati con il vento di quell'ora.</div>
        )
      )}
    </div>
  )
}

export default function RoutePanel({ route, routeWx, routeOptions, computing, gpsOk, bridgeConfigured, autopilot, duration, offline, boatPosition, gribStatus }) {
  const [nameInput, setNameInput] = useState('')
  const {
    activeRouteOption,
    setActiveRouteOption,
    addSavedRoute,
    planSpeed,
    setPlanSpeed,
    departureOffsetH,
    setDepartureOffsetH,
    routeDraft,
    setRouteDraft,
    routeEditing,
    setRouteEditing,
    routeNavigating,
    setRouteNavigating,
    activeWaypointIdx,
    setActiveWaypointIdx,
    deleteSavedRoute,
    savedRoutes,
    routeApplied,
    applyRouteOption,
    restoreDrawnRoute,
  } = useAppFields('activeRouteOption', 'setActiveRouteOption', 'addSavedRoute', 'planSpeed', 'setPlanSpeed', 'departureOffsetH', 'setDepartureOffsetH', 'routeDraft', 'setRouteDraft', 'routeEditing', 'setRouteEditing', 'routeNavigating', 'setRouteNavigating', 'activeWaypointIdx', 'setActiveWaypointIdx', 'deleteSavedRoute', 'savedRoutes', 'routeApplied', 'applyRouteOption', 'restoreDrawnRoute')

  const { waypoints, totalNm, nav } = route
  // Vale finché la rotta è quella presa dall'opzione: una modifica la rende di nuovo tua
  const applied = routeApplied?.waypoints === routeDraft.waypoints ? routeApplied : null

  const undoWaypoint = () =>
    setRouteDraft((d) => ({ ...d, waypoints: d.waypoints.slice(0, -1) }))

  const clearDraftLocal = () => {
    setRouteDraft({ name: '', waypoints: [] })
    setRouteEditing(false)
  }

  const saveRoute = (name) => {
    const finalName = (name || '').trim() || `Rotta ${(savedRoutes?.length || 0) + 1}`
    addSavedRoute({
      name: finalName,
      waypoints: route.waypoints,
    })
    setRouteDraft((d) => ({ ...d, name: finalName }))
    setRouteEditing(false)
  }

  // Nuova rotta: si chiude la scheda per lasciare libera la carta. Dalla
  // posizione attuale basta il punto di arrivo, altrimenti partenza e arrivo
  const startRoute = (fromBoat) => {
    const waypoints = fromBoat ? [{ id: `w${Date.now().toString(36)}`, lat: boatPosition.lat, lon: boatPosition.lon, name: 'WP1' }] : []
    setRouteDraft({ name: '', waypoints })
    setRouteEditing(true)
    useAppStore.getState().setActiveDrawer(null)
  }

  // ---- 1. NO ROUTE ----
  if (!routeEditing && waypoints.length === 0) {
    return (
      <div className="flex h-full flex-col">
        <div className="p-3">
          <BigButton primary disabled={!boatPosition} onClick={() => startRoute(true)}>
            <Navigation size={15} />
            NUOVA ROTTA DA QUI
          </BigButton>
          <div className="pb-2 pt-1 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
            {boatPosition ? 'Parte dalla posizione attuale: tocca sulla carta il punto di arrivo.' : 'Serve il segnale GPS.'}
          </div>
          <BigButton onClick={() => startRoute(false)}>
            <Plus size={15} />
            NUOVA ROTTA ALTROVE
          </BigButton>
          <div className="pt-1 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
            Tocca sulla carta il punto di partenza e poi quello di arrivo.
          </div>
        </div>
        <div className="scroll-y min-h-0 flex-1">
          <SavedRoutes />
        </div>
      </div>
    )
  }

  // ---- 2. EDITOR ----
  if (routeEditing) {
    return (
      <div className="flex h-full flex-col">
        <div className="border-b border-line bg-warn/5 p-3">
          <div className="text-xs font-semibold tracking-wider text-warn">
            TOCCA IL MARE PER AGGIUNGERE WAYPOINT
          </div>
          <div className="pt-1 text-[calc(10px*var(--fs))] text-fog">
            Trascina per spostare · tocca un waypoint per eliminarlo · tocca la linea per inserirne uno in mezzo
          </div>
        </div>

        <div className="flex items-baseline justify-between border-b border-line px-3 py-2">
          <span className="text-lg font-bold text-paper tabular">
            {waypoints.length} <span className="text-[calc(10px*var(--fs))] text-fog">WP</span>
          </span>
          <span className="text-lg font-bold text-phos tabular">
            {totalNm.toFixed(1)} <span className="text-[calc(10px*var(--fs))] text-fog">nm</span>
          </span>
          <button
            type="button"
            disabled={!waypoints.length}
            onClick={undoWaypoint}
            className="flex items-center gap-1 rounded-md border border-line bg-surface px-3 py-2 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-paper hover:bg-raised disabled:opacity-40"
          >
            <Undo2 size={13} />
            UNDO
          </button>
        </div>

        <div className="border-b border-line p-3">
          <input
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={route.routeName || 'Nome rotta (es. Palau → Bonifacio)'}
            className="mb-2 w-full rounded-md border border-line bg-surface px-2.5 py-2.5 text-xs text-paper outline-none focus:border-phos"
          />
          <BigButton
            primary
            disabled={waypoints.length < 2}
            onClick={() => {
              saveRoute(nameInput || route.routeName)
              setNameInput('')
            }}
          >
            <Check size={15} />
            SALVA ROTTA
          </BigButton>
          {waypoints.length < 2 && (
            <div className="pt-1 text-[calc(10px*var(--fs))] text-fog">Servono almeno 2 waypoint</div>
          )}
          <button
            type="button"
            onClick={clearDraftLocal}
            className="mt-1.5 w-full rounded-md border border-line bg-surface py-2 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-danger hover:bg-raised"
          >
            ANNULLA E SVUOTA
          </button>
        </div>

        <RouteHazards route={route} />
        <div className="scroll-y min-h-0 flex-1">
          {route.legs.map((leg, i) => (
            <div key={`${leg.from.id}-${leg.to.id}`} className="border-b border-line">
              <div className="flex items-center justify-between px-3 py-1.5">
                <span className="text-xs text-paper">
                  {leg.from.name} → {leg.to.name}
                </span>
                <span className="text-[calc(10px*var(--fs))] text-fog tabular">
                  {metersToNm(leg.dist).toFixed(1)} nm · {formatDeg(leg.brg)}°
                </span>
              </div>
              <LegHazard result={route.hazards?.[i]} minDepth={route.minDepth} onFix={(onProgress) => route.fixLeg(i, onProgress)} />
            </div>
          ))}
        </div>
      </div>
    )
  }

  // ---- 3. PLAN ----
  const etas = etaTimes(waypoints, planSpeed, Date.now() + departureOffsetH * 3600 * 1000)
  const totalMs = etas[etas.length - 1] - etas[0]
  let cumNm = 0
  const cumDists = waypoints.map((w, i) => {
    if (i > 0) cumNm += metersToNm(route.legs[i - 1].dist)
    return cumNm
  })

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-paper">
            {route.routeName || 'Rotta senza nome'}
          </div>
          <div className="text-[calc(10px*var(--fs))] text-phos tabular">
            {totalNm.toFixed(1)} nm · {fmtDuration(totalMs)} a {planSpeed} kn
          </div>
        </div>
        <button
          type="button"
          title="Modifica rotta"
          onClick={() => setRouteEditing(true)}
          className="flex h-10 w-10 flex-none items-center justify-center rounded-md border border-line text-fog hover:text-paper hover:bg-raised"
        >
          <Pencil size={15} />
        </button>
      </div>

      <RouteHazards route={route} />
      <OfflineBox offline={offline} />

      {/* Live NAV */}
      {nav && (
        <div className="border-b border-line bg-surface p-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-xs font-semibold tracking-widest text-phos">
              → {nav.dest.name}
            </span>
            <span className="text-[calc(10px*var(--fs))] text-fog">
              ETA {fmtTime(nav.etaMs)}
              {/* Tempo che manca all'arrivo, alla velocità attuale (o di progetto) */}
              <b className="ml-1.5 font-mono text-paper">tra {fmtDuration(Math.max(0, nav.etaMs - Date.now()))}</b>
            </span>
          </div>
          <div className="mt-1 grid grid-cols-3 gap-1 text-center">
            <div>
              <div className="label">DTW</div>
              <div className="font-mono text-xl font-bold text-paper">
                {nav.dtwNm.toFixed(1)}
                <span className="text-[calc(9px*var(--fs))] text-fog"> nm</span>
              </div>
            </div>
            <div>
              <div className="label">BTW</div>
              <div className="font-mono text-xl font-bold text-paper">
                {formatDeg(nav.btw)}°
              </div>
            </div>
            <div>
              <div className="label">XTE</div>
              <div
                className={`font-mono text-xl font-bold ${
                  Math.abs(nav.xte) > 185 ? 'text-warn' : 'text-paper'
                }`}
              >
                {Math.abs(metersToNm(nav.xte)).toFixed(2)}
                <span className="text-[calc(9px*var(--fs))] text-fog"> {nav.xte < 0 ? '◀' : '▶'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="scroll-y min-h-0 flex-1">
        {/* Weather routing suggestions */}
        {waypoints.length >= 2 && (
          <div className="border-b border-line p-2.5">
            <div className="flex items-center justify-between pb-2">
              <div className="label flex items-center gap-1">
                <Sparkles size={12} className="text-phos" />
                WEATHER ROUTING
              </div>
              {computing && (
                <span className="text-[calc(9px*var(--fs))] text-phos pulse-soft">CALCOLO…</span>
              )}
              {!computing && duration != null && (
                <span className="text-[calc(9px*var(--fs))] text-fog-dim font-mono">{(duration / 1000).toFixed(1)}s</span>
              )}
            </div>
            <RoutingSetup gribStatus={gribStatus} />
            <div className="grid grid-cols-3 gap-1.5">
              {ROUTE_TYPES.map((t) => {
                const opt = routeOptions?.[t.key]
                const Icon = t.icon
                const isActive = activeRouteOption === t.key
                return (
                  <button
                    key={t.key}
                    type="button"
                    disabled={!opt}
                    onClick={() => setActiveRouteOption(t.key)}
                    className={`rounded-md border p-2 text-center transition-all ${
                      isActive
                        ? 'border-phos bg-phos/10'
                        : opt
                          ? 'border-line bg-surface hover:bg-raised'
                          : 'border-line bg-surface opacity-40'
                    }`}
                    style={isActive ? { boxShadow: `0 0 12px ${t.color}33` } : undefined}
                  >
                    <Icon size={14} className="mx-auto mb-1" style={{ color: t.color }} />
                    <div className="text-[calc(9px*var(--fs))] font-bold tracking-widest text-paper">{t.label}</div>
                    {opt ? (
                      <div className="mt-0.5 text-[calc(9px*var(--fs))] text-fog tabular">
                        {opt.durationH.toFixed(1)}h · {opt.distNm.toFixed(0)}nm
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[calc(9px*var(--fs))] text-fog-dim">—</div>
                    )}
                  </button>
                )
              })}
            </div>
            {routeOptions?.[activeRouteOption] && (
              <div className="mt-2 rounded-md border border-line bg-surface p-2 text-[calc(10px*var(--fs))] text-fog">
                <div className="text-paper font-semibold mb-1">
                  {ROUTE_TYPES.find((t) => t.key === activeRouteOption)?.desc}
                </div>
                <div className="flex justify-between">
                  <span>ETA: <b className="text-phos font-mono">{fmtDayTime(routeOptions[activeRouteOption].etaMs)}</b></span>
                  <span>Media: <b className="text-paper font-mono">{routeOptions[activeRouteOption].avgSpeedKn.toFixed(1)}kn</b></span>
                </div>
                <div className="mt-1 flex justify-between">
                  <span>Vento max: <b className="text-paper font-mono">{routeOptions[activeRouteOption].maxWindKn.toFixed(0)}kn</b></span>
                  <span>Onda max: <b className="text-paper font-mono">{routeOptions[activeRouteOption].maxWaveM.toFixed(1)}m</b></span>
                </div>
                {routeOptions[activeRouteOption].motorHours > 0.05 && (
                  <div className="mt-1">
                    A motore: <b className="text-paper font-mono">{routeOptions[activeRouteOption].motorHours.toFixed(1).replace('.', ',')} h</b> su {routeOptions[activeRouteOption].durationH.toFixed(1).replace('.', ',')} h
                  </div>
                )}
              </div>
            )}
            {routeOptions?.[activeRouteOption] && (
              <div className="mt-2 space-y-1.5">
                <BigButton
                  primary
                  disabled={applied?.option === activeRouteOption}
                  onClick={() => applyRouteOption(activeRouteOption, routeOptions[activeRouteOption].waypoints)}
                >
                  {applied?.option === activeRouteOption ? 'ROTTA IN USO' : 'USA QUESTA ROTTA'}
                </BigButton>
                {applied && <BigButton onClick={restoreDrawnRoute}>TORNA ALLA MIA ROTTA</BigButton>}
              </div>
            )}

            {/* Comparison table — tutte e 3 le rotte a confronto */}
            {routeOptions && (routeOptions.fastest || routeOptions.comfortable || routeOptions.safest) && (
              <div className="mt-2 rounded-md border border-line bg-surface overflow-hidden">
                <div className="grid grid-cols-4 gap-1 px-2 py-1.5 border-b border-line text-[calc(9px*var(--fs))] font-bold tracking-wider text-fog">
                  <span>Rot</span>
                  <span className="text-right">ETA</span>
                  <span className="text-right">Dist</span>
                  <span className="text-right">Conf</span>
                </div>
                {ROUTE_TYPES.map((t) => {
                  const opt = routeOptions[t.key]
                  if (!opt) return null
                  const isActive = activeRouteOption === t.key
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setActiveRouteOption(t.key)}
                      className={`grid grid-cols-4 gap-1 px-2 py-1.5 w-full text-[calc(10px*var(--fs))] tabular transition-colors ${
                        isActive ? 'bg-phos/10' : 'hover:bg-raised'
                      }`}
                    >
                      <span style={{ color: t.color }} className="font-semibold">{t.label}</span>
                      <span className="text-right text-paper">
                        {new Date(opt.etaMs).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className="text-right text-paper">{opt.distNm.toFixed(1)}nm</span>
                      <span className={`text-right ${opt.comfortScore > 5 ? 'text-danger' : opt.comfortScore > 2 ? 'text-warn' : 'text-phos'}`}>
                        {opt.comfortScore.toFixed(1)}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
            {routeOptions?.allSame && (
              <div className="mt-2 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
                Le tre rotte coincidono: con queste previsioni non c'è un percorso più comodo di quello veloce.
              </div>
            )}
            {!routeOptions?.allSame && routeOptions?.sameAs?.[activeRouteOption] && (
              <div className="mt-2 text-[calc(10px*var(--fs))] leading-relaxed text-fog">
                Coincide con un'altra opzione: con queste previsioni non c'è di meglio.
              </div>
            )}
            {routeOptions?.fastest && !routeOptions[activeRouteOption] && (
              <div className="mt-2 text-[calc(10px*var(--fs))] font-semibold leading-relaxed text-warn">
                A questa andatura si incontra vento oltre 35 kn o onda oltre 4 m: meglio rimandare.
              </div>
            )}
            {routeOptions?.[activeRouteOption]?.overLimits && (
              <div className="mt-2 text-[calc(10px*var(--fs))] font-semibold leading-relaxed text-warn">
                Anche questa rotta supera i limiti dell'opzione in un tratto: valuta di partire in un altro momento.
              </div>
            )}
            {routeOptions?.[activeRouteOption]?.unsafe && (
              <div className="mt-2 text-[calc(10px*var(--fs))] font-semibold leading-relaxed text-warn">
                Questa rotta tocca ancora terra o bassi fondali: controllala sulla carta prima di usarla.
              </div>
            )}
            {routeOptions?.[activeRouteOption]?.coarseLand && (
              <div className="mt-2 text-[calc(10px*var(--fs))] font-semibold leading-relaxed text-warn">
                Costa dettagliata non disponibile: la rotta può passare su terra, controllala sulla carta.
              </div>
            )}
            {routeOptions?.[activeRouteOption]?.widePorts && (
              <div className="mt-2 text-[calc(10px*var(--fs))] font-semibold leading-relaxed text-warn">
                Uscita dal porto o arrivo da controllare a vista: qui la rotta può tagliare moli e costa.
              </div>
            )}
            {!routeOptions && !computing && (
              <div className="mt-2 text-[calc(10px*var(--fs))] text-fog-dim text-center">
                In attesa dati vento (GRIB)…
              </div>
            )}
          </div>
        )}

        {/* Departure & speed */}
        <div className="border-b border-line p-2.5">
          <div className="label pb-1.5">Partenza</div>
          <DepartureChooser value={departureOffsetH} onChange={setDepartureOffsetH} />
          <div className="flex items-center justify-between pt-2">
            <span className="label">Velocità piano</span>
            <span className="font-mono text-xs font-bold text-paper">{planSpeed} kn</span>
          </div>
          <input
            type="range"
            min="3"
            max="10"
            step="0.5"
            value={planSpeed}
            onChange={(e) => setPlanSpeed(Number(e.target.value))}
            className="w-full mt-1"
          />
        </div>

        {/* Waypoint table */}
        <div className="label px-3 pt-2">Piano orario</div>
        {waypoints.map((w, i) => {
          const isActive = nav && nav.idx === i
          return (
            <div
              key={w.id}
              className={`flex items-baseline justify-between border-b border-line px-3 py-1.5 ${
                isActive ? 'bg-phos/5' : ''
              }`}
            >
              <span className={`text-xs font-semibold ${isActive ? 'text-phos' : 'text-paper'}`}>
                {w.name}
              </span>
              <span className="font-mono text-xs text-paper">
                {fmtDayTime(etas[i])}
              </span>
              <span className="w-16 text-right font-mono text-[calc(10px*var(--fs))] text-fog">
                {cumDists[i].toFixed(1)} nm
              </span>
            </div>
          )
        })}
        <div className="flex items-baseline justify-between px-3 py-2">
          <span className="label">Arrivo</span>
          <span className="font-mono text-xs font-bold text-phos">
            {fmtDayTime(etas[etas.length - 1])} · {fmtDuration(totalMs)}
          </span>
        </div>

        <SavedRoutes />
      </div>

      {/* Actions */}
      <div className="flex flex-none gap-1.5 border-t border-line p-2">
        {!routeNavigating ? (
          <button
            type="button"
            disabled={!gpsOk}
            onClick={() => {
              useAppStore.setState({ routeNavigating: true, activeWaypointIdx: 1 })
            }}
            className={`touch flex flex-[2] items-center justify-center gap-2 rounded-md border py-3 text-xs font-semibold tracking-[0.2em] transition-all ${
              gpsOk
                ? 'border-phos bg-phos/15 text-phos hover:bg-phos/25'
                : 'border-line text-fog opacity-50'
            }`}
          >
            <Play size={14} />
            NAVIGA
          </button>
        ) : (
          <button
            type="button"
            onClick={() => useAppStore.setState({ routeNavigating: false })}
            className="touch flex flex-[2] items-center justify-center gap-2 rounded-md border border-danger/50 bg-danger/15 py-3 text-xs font-semibold tracking-[0.2em] text-danger"
          >
            <Square size={14} />
            STOP NAV
          </button>
        )}
        <button
          type="button"
          title="Esporta GPX"
          onClick={() =>
            downloadFile(
              `${(route.routeName || 'rotta').replace(/\s+/g, '-')}.gpx`,
              routeToGPX(waypoints, route.routeName || 'Rotta TIMONE')
            )
          }
          className="touch flex flex-1 items-center justify-center rounded-md border border-line bg-surface py-3 text-fog hover:text-paper hover:bg-raised"
        >
          <Download size={13} />
        </button>
        <button
          type="button"
          title="Elimina"
          onClick={clearDraftLocal}
          className="touch flex flex-1 items-center justify-center rounded-md border border-line bg-surface py-3 text-danger hover:bg-raised"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  )
}
