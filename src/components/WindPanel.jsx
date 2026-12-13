import { X } from 'lucide-react'
import { cardinal, formatDeg } from '../lib/geo.js'

/*
 * Strumento del vento a lancetta, leggibile dal pozzetto: la lancetta è il
 * vento apparente rispetto alla prua (0 in alto), i settori rosso (sinistra)
 * e verde (dritta) sono la bolina, la tacca azzurra sul bordo è il vento
 * reale. Sotto i numeri: apparente, reale, velocità, rotta, VMG e quanto si
 * va rispetto alla polare della barca. Senza centralina il vento reale è la
 * previsione nel punto e la corsa viene dal GPS (lib/windCalc.js).
 */

const C = 130 // centro del quadrante (viewBox 260)
const R = 112 // raggio del bordo
const PORT = '#FF5252'
const STBD = '#2FBF71'
const TRUE_C = '#4FC3F7'

const fmt1 = (v) => v.toFixed(1).replace('.', ',')
const pt = (deg, r) => [C + r * Math.sin((deg * Math.PI) / 180), C - r * Math.cos((deg * Math.PI) / 180)]

function arc(from, to, r) {
  const [x1, y1] = pt(from, r)
  const [x2, y2] = pt(to, r)
  return `M${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 0 1 ${x2.toFixed(1)},${y2.toFixed(1)}`
}

// compact: in piccolo a fianco di SOG e COG, senza numeri e con tacche più spesse.
// Barca ferma (niente rotta, niente angoli): nord in alto e lancetta azzurra
// verso dove viene il vento reale (twd), invece del quadrante vuoto
function Dial({ awa, twa, twd = null, compact = false, className = 'mx-auto block w-full max-w-[340px]' }) {
  const northUp = awa == null && twd != null
  const ticks = []
  for (let a = 0; a < 360; a += compact ? 30 : 10) {
    const big = a % 30 === 0
    const [x1, y1] = pt(a, R - (big ? (compact ? 18 : 14) : 7))
    const [x2, y2] = pt(a, R)
    ticks.push(<line key={a} x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeWidth={compact ? 6 : big ? 2.5 : 1.2} />)
  }
  const labels = northUp ? [] : compact ? [] : [30, 60, 90, 120, 150].flatMap((a) => [a, -a])
  const compass = northUp ? (compact ? [[0, 'N']] : [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) : []
  return (
    <svg viewBox="0 0 260 260" className={`${className} text-fog`}>
      <circle cx={C} cy={C} r={R + 6} fill="#0b0f14" stroke="currentColor" strokeOpacity="0.5" strokeWidth="2" />
      {/* Settori di bolina: 20–60° a sinistra (rosso) e a dritta (verde) */}
      {!northUp && <path d={arc(-60, -20, R - 4)} fill="none" stroke={PORT} strokeWidth={compact ? 16 : 8} />}
      {!northUp && <path d={arc(20, 60, R - 4)} fill="none" stroke={STBD} strokeWidth={compact ? 16 : 8} />}
      {ticks}
      {compass.map(([a, t]) => {
        const [x, y] = pt(a, R - (compact ? 40 : 30))
        return (
          <text key={t} x={x} y={y + (compact ? 12 : 6)} textAnchor="middle" fontSize={compact ? 36 : 17} fontWeight="700" fill={t === 'N' ? '#FF5252' : '#C9D1D9'}>
            {t}
          </text>
        )
      })}
      {labels.map((a) => {
        const [x, y] = pt(a, R - 28)
        return (
          <text key={a} x={x} y={y + 4} textAnchor="middle" fontSize="13" fontWeight="600" fill="#C9D1D9">
            {Math.abs(a)}
          </text>
        )
      })}
      {/* Barca al centro, prua in alto */}
      {!northUp && <path d={`M${C},${C - 26} C${C + 12},${C - 10} ${C + 11},${C + 14} ${C + 7},${C + 22} L${C - 7},${C + 22} C${C - 11},${C + 14} ${C - 12},${C - 10} ${C},${C - 26} Z`} fill="none" stroke="#C9D1D9" strokeWidth="1.6" />}
      {/* Vento reale: tacca azzurra sul bordo */}
      {twa != null && (
        <g transform={`rotate(${twa} ${C} ${C})`}>
          <path d={`M${C},${C - R - 4} l-8,-12 l16,0 Z`} fill={TRUE_C} stroke="#0b0f14" strokeWidth="1.5" />
        </g>
      )}
      {/* Vento apparente: la lancetta */}
      {awa != null && (
        <g transform={`rotate(${awa} ${C} ${C})`}>
          <line x1={C} y1={C + 18} x2={C} y2={C - R + 18} stroke="#F2F2F2" strokeWidth={compact ? 9 : 4} strokeLinecap="round" />
          <path d={compact ? `M${C},${C - R + 2} l-18,30 l36,0 Z` : `M${C},${C - R + 4} l-9,18 l18,0 Z`} fill="#F2F2F2" />
        </g>
      )}
      {/* Ferma: la lancetta azzurra dice da dove viene il vento reale */}
      {northUp && (
        <g transform={`rotate(${twd} ${C} ${C})`}>
          <line x1={C} y1={C + 18} x2={C} y2={C - R + 18} stroke={TRUE_C} strokeWidth={compact ? 9 : 4} strokeLinecap="round" />
          <path d={compact ? `M${C},${C - R + 2} l-18,30 l36,0 Z` : `M${C},${C - R + 4} l-9,18 l18,0 Z`} fill={TRUE_C} />
        </g>
      )}
      <circle cx={C} cy={C} r={compact ? 12 : 6} fill="#F2F2F2" stroke="#0b0f14" strokeWidth="2" />
    </svg>
  )
}

// Riquadro come quelli di SOG e COG, numeri un po' più piccoli
function MiniCell({ label, value, tone }) {
  return (
    <div className="flex flex-1 flex-col justify-center border border-line bg-panel px-2 py-1">
      <div className="label leading-tight">{label}</div>
      <div className={`text-[28px] font-bold leading-none tracking-tight tabular-nums ${tone}`}>{value}</div>
    </div>
  )
}

/**
 * A fianco del riquadro SOG/COG e alto come tutto il riquadro (coordinate
 * comprese): il quadrante grande a sinistra, AWS, TWS e VMG in colonna a
 * destra. Il tocco riapre lo strumento intero, la × lo toglie.
 */
export function MiniWind({ wind, onOpen, onHide }) {
  const w = wind
  return (
    <div className="glass relative flex flex-none rounded-lg p-1.5">
      <button type="button" onClick={onOpen} title="Apri lo strumento del vento" className="flex items-stretch gap-1.5 text-left">
        <div className="flex items-center justify-center border border-line bg-panel p-1">
          <Dial awa={w?.awa ?? null} twa={w?.twa ?? null} twd={w?.twd ?? null} compact className="h-[calc(140px*var(--fs))] w-[calc(140px*var(--fs))]" />
        </div>
        <div className="flex w-[calc(78px*var(--fs))] flex-col gap-1">
          <MiniCell label="AWS" value={w?.aws != null ? fmt1(w.aws) : '--'} tone="text-warn" />
          <MiniCell label="TWS" value={w?.tws != null ? fmt1(w.tws) : '--'} tone="text-paper" />
          {/* VMG verso il vento: ↑ risalendo, ↓ in poppa */}
          <MiniCell label="VMG" value={w?.vmg != null ? `${w.vmg >= 0 ? '↑' : '↓'}${fmt1(Math.abs(w.vmg))}` : '--'} tone="text-phos" />
        </div>
      </button>
      <button type="button" onClick={onHide} title="Togli il vento da qui" className="absolute right-0.5 top-0.5 flex h-6 w-6 items-center justify-center text-fog">
        <X size={13} />
      </button>
    </div>
  )
}

function Cell({ label, value, unit, tone = 'text-paper', sub }) {
  return (
    <div className="border border-line bg-panel px-2 py-1">
      <div className="label">{label}</div>
      <div className="flex items-baseline gap-1">
        <span className={`text-[calc(24px*var(--fs))] font-bold leading-tight tabular-nums ${tone}`}>{value}</span>
        {unit && <span className="text-[calc(11px*var(--fs))] text-fog">{unit}</span>}
      </div>
      {sub && <div className="truncate text-[calc(9px*var(--fs))] text-fog">{sub}</div>}
    </div>
  )
}

const angleText = (a) => (a == null ? '--' : `${Math.round(Math.abs(a))}`)
const sideTone = (a) => (a == null ? 'text-fog' : a < 0 ? 'text-danger' : 'text-[#2FBF71]')
const sideWord = (a) => (a == null ? '' : Math.abs(a) < 1 || Math.abs(a) > 179 ? '' : a < 0 ? 'a sinistra' : 'a dritta')

export default function WindPanel({ wind, gust, sourceText }) {
  const w = wind
  return (
    <div className="flex h-full flex-col border-r border-line bg-abyss">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="whitespace-nowrap text-sm font-bold tracking-[0.2em] text-phos">VENTO</span>
        <span className="label truncate pl-2">{sourceText}</span>
      </div>

      <div className="panel-scroll min-h-0 flex-1 space-y-2 p-1.5">
        {!w ? (
          <div className="p-2 text-[calc(11px*var(--fs))] text-fog">Vento non disponibile: serve la posizione GPS e la previsione (o la centralina).</div>
        ) : (
          <>
            <Dial awa={w.awa} twa={w.twa} twd={w.twd} />
            {!w.moving && (
              <div className="px-1 text-center text-[calc(10px*var(--fs))] text-fog">
                Barca ferma: senza rotta non ci sono angoli rispetto alla prua. Il quadrante è col nord in alto e la lancetta azzurra
                dice da dove viene il vento reale; da 0,8 nodi torna la lancetta del vento apparente.
              </div>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <Cell label="AWA" value={angleText(w.awa)} unit="°" tone={sideTone(w.awa)} sub={sideWord(w.awa) || 'vento apparente'} />
              <Cell label="AWS" value={w.aws != null ? fmt1(w.aws) : '--'} unit="kn" tone="text-warn" sub="vento apparente" />
              <Cell label="TWA" value={angleText(w.twa)} unit="°" tone={sideTone(w.twa)} sub={sideWord(w.twa) || 'vento reale'} />
              <Cell
                label="TWS"
                value={fmt1(w.tws)}
                unit="kn"
                sub={`da ${formatDeg(w.twd)}° ${cardinal(w.twd)}${gust != null && gust > w.tws + 1 ? ` · raff. ${Math.round(gust)}` : ''}`}
              />
              <Cell label="SOG" value={w.sog != null ? fmt1(w.sog) : '--'} unit="kn" sub="velocità sul fondo" />
              <Cell label="COG" value={w.cog != null && w.moving ? formatDeg(w.cog) : '--'} unit="°" sub="rotta sul fondo" />
              <Cell
                label="VMG"
                value={w.vmg != null ? fmt1(Math.abs(w.vmg)) : '--'}
                unit="kn"
                sub={w.vmg == null ? 'verso il vento' : w.vmg >= 0 ? 'risalendo il vento' : 'in poppa, sottovento'}
              />
              <Cell
                label="POLARE"
                value={w.target != null ? fmt1(w.target) : '--'}
                unit="kn"
                tone={w.perf == null ? 'text-paper' : w.perf >= 0.9 ? 'text-phos' : w.perf >= 0.75 ? 'text-paper' : 'text-warn'}
                sub={w.perf != null ? `stai facendo il ${Math.round(w.perf * 100)}%` : 'velocità attesa'}
              />
            </div>
            <div className="border border-line bg-panel px-2 py-1.5 text-[calc(10px*var(--fs))] leading-snug text-fog">
              Angoli migliori con {Math.round(w.tws)} nodi (polare): bolina <span className="font-bold text-paper">{Math.round(w.beat)}°</span> · poppa{' '}
              <span className="font-bold text-paper">{Math.round(w.run)}°</span> dal vento reale.
            </div>
            <div className="px-1 text-[calc(9px*var(--fs))] leading-snug text-fog-dim">
              {w.measured
                ? 'Vento misurato dalla centralina di bordo.'
                : 'Senza sensori: vento reale dalla previsione nel punto dove sei, corsa dal GPS. Con corrente o scarroccio gli angoli sono indicativi.'}{' '}
              Lancetta bianca: vento apparente. Tacca azzurra: vento reale.
            </div>
          </>
        )}
      </div>
    </div>
  )
}
