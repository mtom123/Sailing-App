import { useMemo } from 'react'
import { cardinal } from '../lib/geo.js'
import { CHART_PAD_L, CHART_PAD_R, CHART_W, chartWindow, inWindow, nearestIdx } from '../lib/chartTime.js'
import ChartNow from './ChartNow.jsx'

/*
 * Corrente prevista a 3 giorni (Marine API di Open-Meteo): la velocità è la
 * curva, le frecce dicono verso dove spinge. Da noi la marea è quasi nulla.
 * Serie singola: il titolo la identifica, nessuna legenda necessaria.
 */

const C_CURRENT = '#2EC4B6'
const C_GRID = '#242424'
const C_TEXT = '#9BA0A6'

const W = CHART_W
const PAD_L = CHART_PAD_L
const PAD_R = CHART_PAD_R
const PAD_T = 26 // sopra la curva, la fila delle frecce
const PAD_B = 40 // ore 06/12/18 e, sotto, i giorni (come la previsione)
const H = 76 + PAD_T + PAD_B - 10
const ARROW_Y = 12
const MIN_SCALE_KN = 0.5 // una corrente debole non deve sembrare forte

const fmtKn = (v) => v.toFixed(1).replace('.', ',')

export default function CurrentChart({ hourly, hoverMs = null, onHover = () => {} }) {

  // Stessa finestra degli altri grafici: 12 ore indietro, 60 avanti
  const tick = Math.floor(Date.now() / (5 * 60000))
  const data = useMemo(() => {
    const win = chartWindow()
    const rows = inWindow(hourly, win)
    const speeds = rows.map((h) => h.current)
    const valid = speeds.filter((v) => v != null)
    if (valid.length < 2) return null
    const max = Math.max(...valid, MIN_SCALE_KN)
    return { rows, win, speeds, max, nowIdx: nearestIdx(rows, win.now) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hourly, tick])

  if (!data) {
    return <div className="label p-2">Corrente non disponibile per questa zona</div>
  }

  const { win, rows } = data
  const sx = (i) => win.sx(rows[i].ms)
  const sy = (v) => PAD_T + (1 - v / data.max) * (H - PAD_T - PAD_B)

  let lineD = ''
  let areaD = ''
  let pen = false
  data.speeds.forEach((v, i) => {
    if (v == null) {
      pen = false
      return
    }
    const seg = `${sx(i).toFixed(1)},${sy(v).toFixed(1)}`
    lineD += `${pen ? 'L' : 'M'}${seg}`
    areaD += `${pen ? 'L' : `M${sx(i).toFixed(1)},${H - PAD_B} L`}${seg}`
    pen = true
  })
  if (pen) areaD += ` L${sx(rows.length - 1).toFixed(1)},${H - PAD_B} Z`

  const handlePointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    onHover(win.tAt(x))
  }

  const hoverIdx = hoverMs != null ? nearestIdx(rows, hoverMs) : null
  const idx = hoverIdx != null ? hoverIdx : data.nowIdx
  const speed = data.speeds[idx]
  const dir = rows[idx].currentDir

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="label">Corrente</span>
        <span className="text-[calc(10px*var(--fs))] text-paper tabular-nums">
          {speed != null ? `${fmtKn(speed)} kn` : '--'}
          {dir != null ? ` verso ${Math.round(dir)}° ${cardinal(dir)}` : ''}
          {' · '}
          {new Date(rows[idx].ms).toLocaleString('it-IT', {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => onHover(null)}
      >
        <line x1={PAD_L} x2={W - PAD_R} y1={H - PAD_B} y2={H - PAD_B} stroke={C_GRID} />
        <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T} y2={PAD_T} stroke={C_GRID} />
        <text x={PAD_L - 3} y={PAD_T + 3} textAnchor="end" fontSize="7" fill={C_TEXT}>
          {fmtKn(data.max)}
        </text>
        <text x={PAD_L - 3} y={H - PAD_B + 3} textAnchor="end" fontSize="7" fill={C_TEXT}>
          0
        </text>
        {win.hours.map((h) => {
          const row = rows[nearestIdx(rows, h.t)]
          return (
            <g key={`h${h.t}`}>
              <line x1={win.sx(h.t)} x2={win.sx(h.t)} y1={PAD_T} y2={H - PAD_B} stroke={C_TEXT} strokeOpacity="0.18" />
              <line x1={win.sx(h.t)} x2={win.sx(h.t)} y1={H - PAD_B} y2={H - PAD_B + 3} stroke={C_TEXT} />
              <text x={win.sx(h.t)} y={H - PAD_B + 14} textAnchor="middle" fontSize="10.5" fill={C_TEXT}>
                {h.label}
              </text>
              {row && Math.abs(row.ms - h.t) < 3600000 && row.currentDir != null && (
                <path
                  d="M0,-7 L4,1 L1,0 L1,7 L-1,7 L-1,0 L-4,1 Z"
                  fill={C_CURRENT}
                  transform={`translate(${win.sx(h.t).toFixed(1)},${ARROW_Y}) rotate(${row.currentDir})`}
                />
              )}
            </g>
          )
        })}
        {win.days.map((d) => (
          <g key={`d${d.t}`}>
            {!d.edge && <line x1={win.sx(d.t)} x2={win.sx(d.t)} y1={PAD_T} y2={H - PAD_B + 18} stroke={C_TEXT} strokeOpacity="0.45" />}
            <text x={win.sx(d.t) + 3} y={H - PAD_B + 31} fontSize="11.5" fontWeight="bold" fill={C_TEXT} style={{ textTransform: 'capitalize' }}>
              {d.label}
            </text>
          </g>
        ))}
        <path d={areaD} fill={C_CURRENT} opacity="0.16" />
        <path d={lineD} fill="none" stroke={C_CURRENT} strokeWidth="2" strokeLinejoin="round" />
        <ChartNow x={win.sx(win.now)} y1={PAD_T} y2={H - PAD_B} />
        {hoverMs != null && (
          <line x1={win.sx(hoverMs)} x2={win.sx(hoverMs)} y1={PAD_T} y2={H - PAD_B} stroke="#F2F2F2" strokeWidth="1" opacity="0.35" />
        )}
        {hoverIdx != null && speed != null && (
          <circle cx={sx(hoverIdx)} cy={sy(speed)} r="3.5" fill={C_CURRENT} stroke="#121212" strokeWidth="2" />
        )}
      </svg>
      <div className="px-1 text-[calc(9px*var(--fs))] leading-relaxed text-fog-dim">
        Previsione al largo: vicino a costa e nei porti è solo indicativa.
      </div>
    </div>
  )
}
