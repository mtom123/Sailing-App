import { useMemo } from 'react'
import { RAPID_3H, STORM_3H, alarming, baroReason, dropOver, pressureAt } from '../lib/barometer.js'
import { CHART_PAD_L, CHART_PAD_R, CHART_W, chartWindow } from '../lib/chartTime.js'
import ChartNow from './ChartNow.jsx'

/*
 * Barografo: le ultime 12 ore e le prossime 60, come gli altri grafici. La curva è il modello; se c'è il
 * barometro di bordo (Signal K) le sue letture sono la linea bianca. I tratti
 * dove si scende di 3,5 hPa in 3 ore sono arancio, da 6 hPa rossi. Sopra, la
 * velocità di cambiamento in hPa/h (media delle 3 ore prima: la tendenza
 * barometrica classica, meno nervosa dell'ora singola), all'ora toccata.
 */

const C_BARO = '#B48CF2'
const C_BOAT = '#F2F2F2'
const C_RAPID = '#FFC933'
const C_STORM = '#FF4545'
const C_GRID = '#242424'
const C_TEXT = '#9BA0A6'

const W = CHART_W
const PAD_L = CHART_PAD_L
const PAD_R = CHART_PAD_R
const PAD_T = 12
const PAD_B = 40
const H = 96 + PAD_T + PAD_B
const MIN_SPAN = 12 // hPa: due ettopascal non devono sembrare un crollo

const HOUR = 3600000
const fmtP = (v) => v.toFixed(1).replace('.', ',')

export default function BaroChart({ baro, hoverMs = null, onHover = () => {} }) {
  const tick = Math.floor(Date.now() / (5 * 60000))

  const data = useMemo(() => {
    const win = chartWindow()
    const { t0, t1 } = win
    const model = (baro?.model || []).filter((x) => x.t >= t0 - HOUR && x.t <= t1 + HOUR)
    const boat = (baro?.measured || []).filter((x) => x.t >= t0)
    const all = [...model, ...boat].map((x) => x.p)
    if (all.length < 2) return null
    let lo = Math.min(...all)
    let hi = Math.max(...all)
    if (hi - lo < MIN_SPAN) {
      const mid = (hi + lo) / 2
      lo = mid - MIN_SPAN / 2
      hi = mid + MIN_SPAN / 2
    }
    lo = Math.floor(lo - 1)
    hi = Math.ceil(hi + 1)
    // Calo in 3 ore lungo la curva, per colorare i tratti
    const falls = model.map((x) => dropOver(baro.model, x.t, 3))
    return { win, model, boat, lo, hi, falls }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baro?.model, baro?.measured, tick])

  if (!data) return <div className="label p-2">Barografo: pressione non ancora disponibile</div>

  const { win } = data
  const { now } = win
  const sx = win.sx
  const sy = (p) => PAD_T + (1 - (p - data.lo) / (data.hi - data.lo)) * (H - PAD_T - PAD_B)
  const clipX = (t) => Math.max(PAD_L, Math.min(W - PAD_R, sx(t)))

  const path = (pts) => pts.map((x, i) => `${i ? 'L' : 'M'}${clipX(x.t).toFixed(1)},${sy(x.p).toFixed(1)}`).join('')
  // Tratti di calo forte: segmento per segmento, del colore del calo
  const fallSegs = []
  data.model.forEach((x, i) => {
    if (i === 0) return
    const f = data.falls[i]
    if (f == null || f < RAPID_3H) return
    const a = data.model[i - 1]
    fallSegs.push({ d: `M${clipX(a.t).toFixed(1)},${sy(a.p).toFixed(1)}L${clipX(x.t).toFixed(1)},${sy(x.p).toFixed(1)}`, c: f >= STORM_3H ? C_STORM : C_RAPID, k: x.t })
  })

  const ticks = []
  for (let p = Math.ceil(data.lo / 5) * 5; p <= data.hi; p += 5) ticks.push(p)

  const showMs = hoverMs ?? now
  const series = data.boat.length > 1 && showMs <= now ? data.boat : baro.model
  const shown = pressureAt(series, showMs) ?? pressureAt(baro.model, showMs)
  // Velocità di cambiamento: + sale, − scende
  const drop3 = dropOver(series, showMs, 3) ?? dropOver(baro.model, showMs, 3)
  const rate = drop3 == null ? null : -drop3 / 3
  const rateTone =
    rate == null ? 'text-fog' : rate <= -STORM_3H / 3 ? 'text-danger' : rate <= -RAPID_3H / 3 ? 'text-warn' : 'text-paper'
  const rateWord =
    rate == null
      ? ''
      : Math.abs(rate) < 0.1
      ? 'stabile'
      : rate > 0
      ? 'in salita'
      : rate <= -STORM_3H / 3
      ? 'calo molto rapido'
      : rate <= -RAPID_3H / 3
      ? 'calo rapido'
      : 'in calo'
  const rateText = rate == null ? '--' : `${Math.abs(rate) < 0.05 ? '' : rate > 0 ? '+' : '−'}${fmtP(Math.abs(rate))}`
  const a = baro.assess
  const d3 = a?.now?.drop3h
  const tone = a ? (a.level === 'storm' ? 'text-danger' : a.level === 'rapid' ? 'text-warn' : 'text-fog') : 'text-fog'

  const handlePointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    onHover(win.tAt(x))
  }

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="label">Barografo</span>
        <span className="text-[calc(10px*var(--fs))] text-paper tabular-nums">
          {shown != null ? `${fmtP(shown)} hPa` : '--'}
          {' · '}
          {hoverMs == null
            ? 'ora'
            : new Date(showMs).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <div className="mb-1 flex items-center justify-between gap-2 border border-line bg-panel px-2 py-1">
        <div className="min-w-0">
          <div className="label leading-tight">Velocità di cambiamento</div>
          {rateWord && (
            <div className={`text-[calc(10px*var(--fs))] leading-tight ${rateTone === 'text-paper' ? 'text-fog' : rateTone}`}>
              {rateWord} · media 3 ore
            </div>
          )}
        </div>
        <div className="flex-none whitespace-nowrap tabular-nums">
          <span className={`text-[calc(18px*var(--fs))] font-bold ${rateTone}`}>
            {rate != null && Math.abs(rate) >= 0.1 ? (rate > 0 ? '↗ ' : '↘ ') : ''}
            {rateText}
          </span>
          <span className="ml-1 text-[calc(10px*var(--fs))] text-fog">hPa/h</span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => onHover(null)}
      >
        {/* Il passato appena più scuro: a sinistra della linea dell'ora c'è la storia */}
        <rect x={PAD_L} y={PAD_T} width={sx(now) - PAD_L} height={H - PAD_T - PAD_B} fill="#FFFFFF" opacity="0.03" />
        {ticks.map((p) => (
          <g key={p}>
            <line x1={PAD_L} x2={W - PAD_R} y1={sy(p)} y2={sy(p)} stroke={C_GRID} />
            <text x={PAD_L - 3} y={sy(p) + 3} textAnchor="end" fontSize="7" fill={C_TEXT}>
              {p}
            </text>
          </g>
        ))}
        {win.hours.map((h) => (
          <g key={`h${h.t}`}>
            <line x1={sx(h.t)} x2={sx(h.t)} y1={PAD_T} y2={H - PAD_B} stroke={C_TEXT} strokeOpacity="0.18" />
            <line x1={sx(h.t)} x2={sx(h.t)} y1={H - PAD_B} y2={H - PAD_B + 3} stroke={C_TEXT} />
            <text x={sx(h.t)} y={H - PAD_B + 14} textAnchor="middle" fontSize="10.5" fill={C_TEXT}>
              {h.label}
            </text>
          </g>
        ))}
        {win.days.map((d) => (
          <g key={`d${d.t}`}>
            {!d.edge && <line x1={sx(d.t)} x2={sx(d.t)} y1={PAD_T} y2={H - PAD_B + 18} stroke={C_TEXT} strokeOpacity="0.45" />}
            <text x={sx(d.t) + 3} y={H - PAD_B + 31} fontSize="11.5" fontWeight="bold" fill={C_TEXT} style={{ textTransform: 'capitalize' }}>
              {d.label}
            </text>
          </g>
        ))}
        <path d={path(data.model)} fill="none" stroke={C_BARO} strokeWidth="2" strokeLinejoin="round" />
        {fallSegs.map((s) => (
          <path key={s.k} d={s.d} fill="none" stroke={s.c} strokeWidth="3.5" strokeLinecap="round" />
        ))}
        {data.boat.length > 1 && <path d={path(data.boat)} fill="none" stroke={C_BOAT} strokeWidth="1.5" strokeLinejoin="round" />}
        <ChartNow x={sx(now)} y1={PAD_T} y2={H - PAD_B} />
        {hoverMs != null && (
          <line x1={sx(hoverMs)} x2={sx(hoverMs)} y1={PAD_T} y2={H - PAD_B} stroke="#F2F2F2" strokeWidth="1" opacity="0.35" />
        )}
        {hoverMs != null && shown != null && <circle cx={sx(showMs)} cy={sy(shown)} r="3.5" fill={C_BARO} stroke="#121212" strokeWidth="2" />}
      </svg>
      <div className={`px-1 text-[calc(10px*var(--fs))] leading-snug tabular-nums ${tone}`}>
        {a && alarming(a.level)
          ? baroReason(a)
          : d3 != null
          ? `Ultime 3 ore: ${d3 > 0 ? '−' : '+'}${fmtP(Math.abs(d3))} hPa (${a.now.source === 'bordo' ? 'barometro di bordo' : 'modello'})`
          : ''}
      </div>
      <div className="px-1 text-[calc(9px*var(--fs))] leading-relaxed text-fog-dim">
        Allarme da −{fmtP(RAPID_3H)} hPa in 3 ore (vento forte), da −{STORM_3H} hPa rischio fortunale.
        {data.boat.length > 1 ? ' Linea bianca: barometro di bordo.' : ''}
      </div>
    </div>
  )
}
