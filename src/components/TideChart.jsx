import { useMemo } from 'react'
import { CHART_PAD_L, CHART_PAD_R, CHART_W, chartWindow } from '../lib/chartTime.js'
import { tideExtremes, waterLevel } from '../lib/tide.js'
import ChartNow from './ChartNow.jsx'

/*
 * Marea: cm d'acqua sopra o sotto il livello medio, 12 ore indietro e 60
 * avanti come gli altri grafici. Sopra, quanta ce n'è adesso e a che ora sono
 * la prossima alta e la prossima bassa: serve per entrare in un fiume o in un cantiere col pescaggio
 * al limite.
 */

const C_TIDE = '#4FA3F7'
const C_GRID = '#242424'
const C_TEXT = '#9BA0A6'
const W = CHART_W
const PAD_L = CHART_PAD_L
const PAD_R = CHART_PAD_R
const PAD_T = 22
const PAD_B = 40
const H = 92 + PAD_T + PAD_B
const MIN_HALF_CM = 20 // pochi centimetri non devono sembrare una marea
const DAY = 86400000

const cm = (v) => {
  const r = Math.round(v)
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}`
}
const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
// "14:00", "domani 06:10", "ven 06:10"
const when = (ms, now) => {
  const day = (t) => new Date(t).setHours(0, 0, 0, 0)
  const d = Math.round((day(ms) - day(now)) / DAY)
  const name = d === 0 ? '' : d === 1 ? 'domani ' : `${new Date(ms).toLocaleDateString('it-IT', { weekday: 'short' })} `
  return `${name}${hhmm(ms)}`
}

const KIND = {
  forecast: 'Previsione: marea, pressione e vento.',
  pressure: 'Calcolata da TIMONE: marea e pressione, senza il vento.',
  astro: 'Solo marea astronomica: manca la pressione, che può spostare l\'acqua di 20–30 cm.',
}

export default function TideChart({ tide, hourly, baro, hoverMs = null, onHover = () => {} }) {
  const tick = Math.floor(Date.now() / (5 * 60000))
  const port = tide?.port
  const levels = tide?.levels
  const model = baro?.model
  const data = useMemo(() => {
    if (!port) return null
    const win = chartWindow()
    // La pressione dove guarda la carta; se manca, quella del barografo
    const here = (hourly || []).filter((h) => h.pressure != null).map((h) => ({ t: new Date(h.t).getTime(), v: h.pressure }))
    const pressures = here.length > 1 ? here : (model || []).map((x) => ({ t: x.t, v: x.p }))
    const { points, kind } = waterLevel(port, win.t0, win.t1, { levels, pressures })
    if (points.length < 2) return null
    const half = Math.ceil(Math.max(MIN_HALF_CM, ...points.map((p) => Math.abs(p.v))) / 10) * 10
    const extremes = tideExtremes(points)
    const next = extremes.filter((e) => e.t > win.now)
    return { win, points, kind, half, extremes, high: next.find((e) => e.high), low: next.find((e) => !e.high) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, levels, hourly, model, tick])

  if (!data) return <div className="label p-2">Marea non disponibile per questa zona</div>

  const { win, points, kind, half, extremes, high, low } = data
  const { now, sx } = win
  const sy = (v) => PAD_T + (1 - (v + half) / (2 * half)) * (H - PAD_T - PAD_B)
  const near = (ms) => points.reduce((a, b) => (Math.abs(b.t - ms) < Math.abs(a.t - ms) ? b : a))
  const showMs = hoverMs ?? now
  const shown = near(showMs)
  const later = near(showMs + 30 * 60000)
  const slope = later.v - shown.v
  const trend = Math.abs(slope) < 0.5 ? 'ferma' : slope > 0 ? 'in salita' : 'in discesa'
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.t).toFixed(1)},${sy(p.v).toFixed(1)}`).join('')
  const area = `${line} L${sx(points[points.length - 1].t).toFixed(1)},${sy(0)} L${sx(points[0].t).toFixed(1)},${sy(0)} Z`

  const handlePointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    onHover(win.tAt(((e.clientX - rect.left) / rect.width) * W))
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <span className="label truncate">Marea · {port.name}</span>
        <span className="flex-none text-[calc(10px*var(--fs))] text-paper tabular-nums">
          {cm(shown.v)} cm · {hoverMs == null ? 'ora' : new Date(showMs).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <div className="mb-1 flex items-center justify-between gap-2 border border-line bg-panel px-2 py-1">
        <div className="min-w-0">
          <div className="label leading-tight">Livello dell&apos;acqua</div>
          <div className="text-[calc(10px*var(--fs))] leading-tight text-fog">{trend}</div>
        </div>
        <div className="flex-none whitespace-nowrap tabular-nums">
          <span className="text-[calc(18px*var(--fs))] font-bold text-paper">
            {trend === 'in salita' ? '↑ ' : trend === 'in discesa' ? '↓ ' : ''}
            {cm(shown.v)}
          </span>
          <span className="ml-1 text-[calc(10px*var(--fs))] text-fog">cm</span>
        </div>
      </div>
      {(high || low) && (
        <div className="mb-1 grid grid-cols-2 gap-1">
          {[
            { label: 'Prossima alta', e: high, tone: 'text-phos' },
            { label: 'Prossima bassa', e: low, tone: 'text-warn' },
          ]
            .sort((p, q) => (p.e?.t ?? Infinity) - (q.e?.t ?? Infinity))
            .map(({ label, e, tone }) => (
              <div key={label} className="border border-line bg-panel px-2 py-1">
                <div className="label leading-tight">{label}</div>
                <div className={`text-[calc(12px*var(--fs))] font-bold tabular-nums ${tone}`}>{e ? `${when(e.t, now)} · ${cm(e.v)}` : '--'}</div>
              </div>
            ))}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => onHover(null)}
      >
        {[half, 0, -half].map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W - PAD_R} y1={sy(v)} y2={sy(v)} stroke={v === 0 ? C_TEXT : C_GRID} strokeOpacity={v === 0 ? 0.6 : 1} strokeDasharray={v === 0 ? '4 3' : undefined} />
            <text x={PAD_L - 3} y={sy(v) + 3} textAnchor="end" fontSize="7" fill={C_TEXT}>
              {v === 0 ? 'medio' : cm(v)}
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
        <path d={area} fill={C_TIDE} opacity="0.16" />
        <path d={line} fill="none" stroke={C_TIDE} strokeWidth="2" strokeLinejoin="round" />
        {/* Ore di alta e bassa, sul grafico */}
        {extremes
          .filter((e) => sx(e.t) > PAD_L + 12 && sx(e.t) < W - PAD_R - 12)
          .map((e) => (
            <g key={e.t} pointerEvents="none">
              <circle cx={sx(e.t)} cy={sy(e.v)} r="2.2" fill={C_TIDE} />
              <text x={sx(e.t)} y={sy(e.v) + (e.high ? -5 : 11)} textAnchor="middle" fontSize="7.5" fontWeight="bold" className="fill-paper">
                {hhmm(e.t)}
              </text>
            </g>
          ))}
        <ChartNow x={sx(now)} y1={PAD_T - 8} y2={H - PAD_B} />
        {hoverMs != null && (
          <>
            <line x1={sx(hoverMs)} x2={sx(hoverMs)} y1={PAD_T} y2={H - PAD_B} stroke="#F2F2F2" strokeWidth="1" opacity="0.35" />
            <circle cx={sx(shown.t)} cy={sy(shown.v)} r="3.5" fill={C_TIDE} stroke="#121212" strokeWidth="2" />
          </>
        )}
      </svg>
      <div className="px-1 text-[calc(9px*var(--fs))] leading-snug text-fog-dim">
        Centimetri d&apos;acqua sopra (+) o sotto (−) il livello medio del mare. {KIND[kind]} Di solito sbaglia di 5–6 cm, a volte di 15–20. Nelle foci
        contano anche la portata del fiume e i fondali che si spostano: qui non ci sono.
      </div>
    </div>
  )
}
