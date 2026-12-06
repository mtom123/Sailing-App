import { useMemo } from 'react'
import { CHART_PAD_L, CHART_PAD_R, CHART_W, chartWindow, inWindow, nearestIdx } from '../lib/chartTime.js'
import ChartNow from './ChartNow.jsx'

/*
 * Previsione a 3 giorni: due pannelli impilati (small multiples) con asse
 * tempo condiviso — vento/raffiche in nodi sopra, altezza onda in metri sotto.
 * Palette serie validata per surface scuro; le raffiche portano anche il
 * tratteggio come codifica secondaria oltre al colore.
 */

const C_WIND = '#17A845'
const C_GUST = '#CC6B27'
const C_WAVE = '#3A86EA'
const C_GRID = '#242424'

const C_TEXT = '#9BA0A6'

const W = CHART_W
const PAD_L = CHART_PAD_L
const PAD_R = CHART_PAD_R
const PANEL_H = 74
const GAP = 26
const AXIS_H = 34 // ore e, sotto, i giorni
const H = PANEL_H * 2 + GAP + AXIS_H + 16

function linePath(values, sx, sy) {
  let d = ''
  let pen = false
  values.forEach((v, i) => {
    if (v == null) {
      pen = false
      return
    }
    d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`
    pen = true
  })
  return d
}

function Panel({ top, values, maxValue, unit, series, sx, hoverIdx }) {
  const sy = (v) => top + PANEL_H - (v / maxValue) * (PANEL_H - 12)
  const gridLines = [0.5, 1].map((f) => maxValue * f)
  return (
    <g>
      {gridLines.map((gv) => (
        <g key={gv}>
          <line
            x1={PAD_L}
            x2={W - PAD_R}
            y1={sy(gv)}
            y2={sy(gv)}
            stroke={C_GRID}
            strokeWidth="1"
          />
          <text x={PAD_L - 3} y={sy(gv) + 3} textAnchor="end" fontSize="7" fill={C_TEXT}>
            {gv % 1 === 0 ? gv : gv.toFixed(1)}
          </text>
        </g>
      ))}
      <line
        x1={PAD_L}
        x2={W - PAD_R}
        y1={top + PANEL_H}
        y2={top + PANEL_H}
        stroke={C_GRID}
        strokeWidth="1"
      />
      <text x={PAD_L} y={top - 3} fontSize="7" fill={C_TEXT}>
        {unit}
      </text>
      {series.map((s) => (
        <path
          key={s.key}
          d={linePath(values[s.key], sx, sy)}
          fill="none"
          stroke={s.color}
          strokeWidth="2"
          strokeDasharray={s.dashed ? '4 3' : 'none'}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {hoverIdx != null &&
        series.map((s) => {
          const v = values[s.key][hoverIdx]
          if (v == null) return null
          return (
            <circle
              key={s.key}
              cx={sx(hoverIdx)}
              cy={sy(v)}
              r="3.5"
              fill={s.color}
              stroke="#121212"
              strokeWidth="2"
            />
          )
        })}
    </g>
  )
}

// hoverMs / onHover: il cursore è uno solo per i tre grafici e per i riquadri in alto
export default function ForecastChart({ hourly, hoverMs = null, onHover = () => {} }) {

  // Stessa finestra degli altri grafici: 12 ore indietro, 60 avanti
  const tick = Math.floor(Date.now() / (5 * 60000))
  const data = useMemo(() => {
    const win = chartWindow()
    const rows = inWindow(hourly, win)
    if (rows.length < 2) return null
    const wind = rows.map((h) => h.wind)
    const gust = rows.map((h) => h.gust)
    const wave = rows.map((h) => h.wave)
    const windMax = Math.max(10, ...wind.filter((v) => v != null), ...gust.filter((v) => v != null))
    const waveMax = Math.max(0.5, ...wave.filter((v) => v != null))
    return { rows, win, wind, gust, wave, windMax: Math.ceil(windMax / 5) * 5, waveMax: Math.ceil(waveMax * 2) / 2, nowIdx: nearestIdx(rows, win.now) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hourly, tick])

  if (!data) {
    return <div className="label p-2">Previsioni non disponibili</div>
  }

  const { win } = data
  const sx = (i) => win.sx(data.rows[i].ms)

  const handlePointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    onHover(win.tAt(x))
  }

  const hoverIdx = hoverMs != null ? nearestIdx(data.rows, hoverMs) : null
  const idx = hoverIdx != null ? hoverIdx : data.nowIdx
  const readout = data.rows[idx]
  const topWind = 12
  const topWave = topWind + PANEL_H + GAP

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="label">Previsione 60 h</span>
        <span className="text-[calc(10px*var(--fs))] text-paper tabular-nums">
          {new Date(readout.t).toLocaleString('it-IT', {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
      <div className="flex gap-3 px-1 pb-1 text-[calc(9px*var(--fs))] uppercase tracking-widest text-fog">
        <span className="flex items-center gap-1">
          <span className="inline-block h-[3px] w-4" style={{ background: C_WIND }} />
          Vento {readout.wind != null ? `${readout.wind.toFixed(0)} kn` : '--'}
        </span>
        <span className="flex items-center gap-1">
          <svg width="16" height="3">
            <line x1="0" y1="1.5" x2="16" y2="1.5" stroke={C_GUST} strokeWidth="3" strokeDasharray="4 3" />
          </svg>
          Raffiche {readout.gust != null ? `${readout.gust.toFixed(0)} kn` : '--'}
        </span>
      </div>
      <div className="flex gap-3 px-1 pb-1 text-[calc(9px*var(--fs))] uppercase tracking-widest text-fog">
        <span className="flex items-center gap-1">
          <span className="inline-block h-[3px] w-4" style={{ background: C_WAVE }} />
          Onda {readout.wave != null ? `${readout.wave.toFixed(1)} m` : '--'}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => onHover(null)}
      >
        <Panel
          top={topWind}
          values={{ wind: data.wind, gust: data.gust }}
          maxValue={data.windMax}
          unit="kn"
          series={[
            { key: 'wind', color: C_WIND },
            { key: 'gust', color: C_GUST, dashed: true },
          ]}
          sx={sx}
          hoverIdx={hoverIdx}
        />
        <Panel
          top={topWave}
          values={{ wave: data.wave }}
          maxValue={data.waveMax}
          unit="m"
          series={[{ key: 'wave', color: C_WAVE }]}
          sx={sx}
          hoverIdx={hoverIdx}
        />
        {win.hours.map((h) => (
          <g key={`h${h.t}`}>
            {/* Semitrasparenti: leggere sia sul tema scuro sia su quello giorno */}
            <line x1={win.sx(h.t)} x2={win.sx(h.t)} y1={topWind} y2={topWave + PANEL_H} stroke={C_TEXT} strokeOpacity="0.18" strokeWidth="1" />
            {[topWind + PANEL_H, topWave + PANEL_H].map((y) => (
              <line key={y} x1={win.sx(h.t)} x2={win.sx(h.t)} y1={y} y2={y + 3} stroke={C_TEXT} strokeWidth="1" />
            ))}
            <text x={win.sx(h.t)} y={topWave + PANEL_H + 14} textAnchor="middle" fontSize="10.5" fill={C_TEXT}>
              {h.label}
            </text>
          </g>
        ))}
        {win.days.map((d) => (
          <g key={`d${d.t}`}>
            {!d.edge && (
              <line x1={win.sx(d.t)} x2={win.sx(d.t)} y1={topWind} y2={topWave + PANEL_H + 18} stroke={C_TEXT} strokeOpacity="0.45" strokeWidth="1" />
            )}
            <text x={win.sx(d.t) + 3} y={topWave + PANEL_H + 31} fontSize="11.5" fontWeight="bold" fill={C_TEXT} style={{ textTransform: 'uppercase' }}>
              {d.label}
            </text>
          </g>
        ))}
        <ChartNow x={win.sx(win.now)} y1={topWind} y2={topWave + PANEL_H} />
        {hoverIdx != null && (
          <line
            x1={sx(hoverIdx)}
            x2={sx(hoverIdx)}
            y1={topWind}
            y2={topWave + PANEL_H}
            stroke="#F2F2F2"
            strokeWidth="1"
            opacity="0.35"
          />
        )}
      </svg>
    </div>
  )
}
