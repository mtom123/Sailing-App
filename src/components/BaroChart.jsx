import { useMemo, useState } from 'react'
import { RAPID_3H, STORM_3H, alarming, baroReason, dropOver, pressureAt } from '../lib/barometer.js'

/*
 * Barografo: le ultime 24 ore e le prossime 48. La curva è il modello; se c'è il
 * barometro di bordo (Signal K) le sue letture sono la linea bianca. I tratti
 * dove si scende di 3,5 hPa in 3 ore sono arancio, da 6 hPa rossi.
 */

const C_BARO = '#B48CF2'
const C_BOAT = '#F2F2F2'
const C_RAPID = '#FFC933'
const C_STORM = '#FF4545'
const C_GRID = '#242424'
const C_TEXT = '#9BA0A6'

const W = 320
const PAD_L = 30
const PAD_R = 6
const PAD_T = 8
const PAD_B = 40
const H = 96 + PAD_T + PAD_B
const PAST_H = 24
const AHEAD_H = 48
const MIN_SPAN = 12 // hPa: due ettopascal non devono sembrare un crollo

const HOUR = 3600000
const fmtP = (v) => v.toFixed(1).replace('.', ',')

export default function BaroChart({ baro }) {
  const [hoverMs, setHoverMs] = useState(null)
  const now = Date.now()
  const t0 = now - PAST_H * HOUR
  const t1 = now + AHEAD_H * HOUR

  const data = useMemo(() => {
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
    const days = []
    const hours = []
    for (let t = Math.ceil(t0 / HOUR) * HOUR; t <= t1; t += HOUR) {
      const d = new Date(t)
      const hh = d.getHours()
      if (hh === 0) days.push({ t, label: d.toLocaleDateString('it-IT', { weekday: 'short' }) })
      if ([6, 12, 18].includes(hh)) hours.push({ t, label: String(hh).padStart(2, '0') })
    }
    return { model, boat, lo, hi, falls, days, hours }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baro?.model, baro?.measured, Math.floor(now / (5 * 60000))])

  if (!data) return <div className="label p-2">Barografo: pressione non ancora disponibile</div>

  const sx = (t) => PAD_L + ((t - t0) / (t1 - t0)) * (W - PAD_L - PAD_R)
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
  const a = baro.assess
  const d3 = a?.now?.drop3h
  const tone = a ? (a.level === 'storm' ? 'text-danger' : a.level === 'rapid' ? 'text-warn' : 'text-fog') : 'text-fog'

  const handlePointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    const t = t0 + ((x - PAD_L) / (W - PAD_L - PAD_R)) * (t1 - t0)
    setHoverMs(Math.max(t0, Math.min(t1, t)))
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
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => setHoverMs(null)}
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
        {data.hours.map((h) => (
          <g key={`h${h.t}`}>
            <line x1={sx(h.t)} x2={sx(h.t)} y1={PAD_T} y2={H - PAD_B} stroke={C_TEXT} strokeOpacity="0.18" />
            <line x1={sx(h.t)} x2={sx(h.t)} y1={H - PAD_B} y2={H - PAD_B + 3} stroke={C_TEXT} />
            <text x={sx(h.t)} y={H - PAD_B + 14} textAnchor="middle" fontSize="10.5" fill={C_TEXT}>
              {h.label}
            </text>
          </g>
        ))}
        {data.days.map((d) => (
          <g key={`d${d.t}`}>
            <line x1={sx(d.t)} x2={sx(d.t)} y1={PAD_T} y2={H - PAD_B + 18} stroke={C_TEXT} strokeOpacity="0.45" />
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
        <line x1={sx(now)} x2={sx(now)} y1={PAD_T} y2={H - PAD_B} stroke="#F2F2F2" strokeWidth="1" strokeDasharray="2 3" opacity="0.6" />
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
