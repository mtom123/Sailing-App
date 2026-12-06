import { useState } from 'react'
import { useAppStore } from '../store/useAppStore.js'
import { Copy, Satellite } from 'lucide-react'
import WindCompass from './WindCompass.jsx'
import ForecastChart from './ForecastChart.jsx'
import CurrentChart from './CurrentChart.jsx'
import BaroChart from './BaroChart.jsx'
import { pressureAt } from '../lib/barometer.js'
import { cardinal, formatCoord, formatDeg } from '../lib/geo.js'
import { trueWind } from '../lib/boatData.js'

/*
 * Sidebar sinistra: strumenti di navigazione.
 * SOG e COG giganti dal GPS dell'iPad, bussola del vento analogica,
 * dati numerici vento/onde, grafici 72h e sorgente AIS.
 */

export function BigValue({ label, value, unit }) {
  return (
    <div className="flex-1 border border-line bg-panel px-2 py-1.5">
      <div className="label">{label}</div>
      <div className="flex items-baseline gap-1">
        <span className="text-[36px] sm:text-[44px] md:text-[52px] font-bold leading-none tracking-tight text-phos tabular-nums">
          {value}
        </span>
        <span className="text-xs text-fog">{unit}</span>
      </div>
    </div>
  )
}

function DataCell({ label, value }) {
  return (
    <div className="border border-line bg-panel px-2 py-1">
      <div className="label">{label}</div>
      <div className="text-sm font-bold text-paper tabular-nums">{value}</div>
    </div>
  )
}

// Strumenti di bordo via Signal K (A027+ ← SeaTalk1): solo se arrivano dati
function BoatInstruments({ data, depthLive }) {
  if (!data) return null
  const tw = trueWind(data)
  const hasAny = depthLive || data.stw != null || data.aws != null
  if (!hasAny) return null
  const side = (a) => (a < 0 ? 'sn' : 'dr')
  return (
    <div className="px-1.5 pb-1.5">
      <div className="label px-1.5 pb-1">Strumenti di bordo</div>
      <div className="grid grid-cols-2 gap-1.5">
        <div className={`border px-2 py-1 ${depthLive?.shallow ? 'border-danger bg-danger/15' : 'border-line bg-panel'}`}>
          <div className="label">Profondità</div>
          <div className={`text-[calc(22px*var(--fs))] font-bold leading-tight tabular-nums ${depthLive?.shallow ? 'text-danger' : 'text-phos'}`}>
            {depthLive ? `${depthLive.depth.toFixed(1).replace('.', ',')} m` : '--'}
          </div>
          {depthLive && <div className="text-[calc(9px*var(--fs))] text-fog">sotto {depthLive.ref}</div>}
        </div>
        <div className="border border-line bg-panel px-2 py-1">
          <div className="label">Vel. acqua</div>
          <div className="text-[calc(22px*var(--fs))] font-bold leading-tight tabular-nums text-paper">
            {data.stw != null ? `${data.stw.toFixed(1).replace('.', ',')} kn` : '--'}
          </div>
        </div>
        <DataCell
          label="Vento app."
          value={data.aws != null && data.awa != null ? `${data.aws.toFixed(0)} kn · ${Math.abs(data.awa).toFixed(0)}° ${side(data.awa)}` : '--'}
        />
        <DataCell
          label="Vento reale"
          value={
            tw
              ? `${tw.tws.toFixed(0)} kn · ${tw.twd != null ? `${formatDeg(tw.twd)}° ${cardinal(tw.twd)}` : `${Math.abs(tw.twa).toFixed(0)}° ${side(tw.twa)}`}`
              : '--'
          }
        />
      </div>
    </div>
  )
}

function pressureTrendGlyph(trend) {
  if (trend == null) return { glyph: '→', color: '#9BA0A6' }
  if (trend <= -2) return { glyph: '▼▼', color: '#FF4545' }
  if (trend <= -0.8) return { glyph: '▼', color: '#FFC933' }
  if (trend >= 0.8) return { glyph: '▲', color: '#3DFF7A' }
  return { glyph: '→', color: '#9BA0A6' }
}

const fmtClock = (d) =>
  d ? d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '--'

// Posizione grande e leggibile, con COPIA per comunicarla in fretta (VHF,
// telefono, messaggio): gradi e primi, come si legge in radio, preceduti dal
// nome della barca (Impostazioni → Configurazione barca)
export function Position({ geo, gpsOk }) {
  const [copied, setCopied] = useState(false)
  const boat = useAppStore((s) => s.boat)
  if (!gpsOk) {
    return <div className="px-3 pb-1 text-[calc(10px*var(--fs))] text-fog">{geo.error || 'In attesa del segnale GPS…'}</div>
  }
  const lat = formatCoord(geo.lat, true)
  const lon = formatCoord(geo.lon, false)
  const copy = async () => {
    // In maiuscolo, una voce per riga, come si scrive un messaggio di posizione
    const text = [
      boat.vesselName && `SAIL BOAT "${boat.vesselName}"`,
      `POSITION: ${lat} ${lon}`,
      boat.callSign && `CALL SIGN: ${boat.callSign}`,
      boat.mmsi && `MMSI: ${boat.mmsi}`,
    ]
      .filter(Boolean)
      .join('\n')
      .toUpperCase()
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Senza permesso agli appunti: copia da un campo di testo selezionato
      const field = document.createElement('textarea')
      field.value = text
      document.body.appendChild(field)
      field.select()
      document.execCommand('copy')
      field.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  return (
    <div className="flex items-stretch gap-1.5 px-1.5 pb-1.5">
      <div className="min-w-0 flex-1 border border-line bg-panel px-2 py-1 font-mono text-[calc(20px*var(--fs))] font-bold leading-tight text-paper tabular-nums">
        <div>{lat}</div>
        <div>{lon}</div>
      </div>
      <button
        type="button"
        onClick={copy}
        title="Copia la posizione"
        className="flex w-[calc(54px*var(--fs))] flex-none flex-col items-center justify-center gap-1 border border-phos bg-phos/10 text-phos active:bg-phos/25"
      >
        <Copy size={18} />
        <span className="text-[calc(9px*var(--fs))] font-bold tracking-wider">{copied ? 'COPIATO' : 'COPIA'}</span>
      </button>
    </div>
  )
}

// L'ora sotto il cursore dei grafici: la riga oraria più vicina
function hourAt(hourly, ms) {
  let best = null
  for (const h of hourly || []) {
    const d = Math.abs(new Date(h.t).getTime() - ms)
    if (!best || d < best.d) best = { h, d }
  }
  return best && best.d <= 90 * 60000 ? best.h : null
}

export default function InstrumentPanel({ geo, weather, sun, moon, boatData, depthLive, baro }) {
  const gpsOk = geo.lat != null && !geo.error
  // Cursore dei grafici, uno per tutti: muovendolo i riquadri in alto mostrano quell'ora
  const [hoverMs, setHoverMs] = useState(null)
  // All'ora intera: i dati sono orari, e riquadri e grafici dicono la stessa ora
  const onHover = (ms) => setHoverMs(ms == null ? null : Math.round(ms / 3600000) * 3600000)
  const at = hoverMs != null ? hourAt(weather.hourly, hoverMs) : null
  const { hourly, pressure } = weather
  const wind = at ? { speed: at.wind, gust: at.gust, dir: at.windDir } : weather.wind
  const wave = at ? { height: at.wave, period: at.wavePeriod, dir: at.waveDir } : weather.wave
  // Il barometro è quello del barografo (dove si è, o di bordo); se manca, il meteo della carta
  const baroNow = baro?.assess?.now
  const baroSeries = baro?.measured?.length > 1 && hoverMs != null && hoverMs <= Date.now() ? baro.measured : baro?.model
  const pressureValue =
    hoverMs != null ? pressureAt(baroSeries, hoverMs) ?? pressureAt(baro?.model, hoverMs) : baroNow?.value ?? pressure?.value ?? null
  const hoverDrop = hoverMs != null && baro?.model ? pressureAt(baro.model, hoverMs - 3 * 3600000) : null
  const trend = pressureTrendGlyph(
    hoverMs != null ? (hoverDrop != null && pressureValue != null ? pressureValue - hoverDrop : null) : baroNow?.drop3h != null ? -baroNow.drop3h : pressure?.trend3h
  )
  const hoverLabel =
    hoverMs != null
      ? new Date(hoverMs).toLocaleString('it-IT', { weekday: 'long', hour: '2-digit', minute: '2-digit' })
      : null

  const boxes = (
    <>
      <div
        className={`mx-1.5 mb-1 rounded px-2 py-0.5 text-center text-[calc(10px*var(--fs))] font-bold tracking-wider ${
          hoverLabel ? 'bg-phos/15 text-phos' : 'text-fog-dim'
        }`}
      >
        {hoverLabel ? `PREVISIONE DI ${hoverLabel.toUpperCase()}` : 'ADESSO · muovi il dito sui grafici per vedere le altre ore'}
      </div>
      <div className={`grid grid-cols-3 gap-1.5 px-1.5 ${hoverLabel ? 'rounded outline outline-1 outline-phos/50' : ''}`}>
        <DataCell
          label="Vento"
          value={wind && wind.speed != null ? `${wind.speed.toFixed(0)} kn` : '--'}
        />
        <DataCell
          label="Raffica"
          value={wind && wind.gust != null ? `${wind.gust.toFixed(0)} kn` : '--'}
        />
        <DataCell
          label="Dir"
          value={wind && wind.dir != null ? `${formatDeg(wind.dir)}° ${cardinal(wind.dir)}` : '--'}
        />
        <DataCell
          label="Onda"
          value={wave && wave.height != null ? `${wave.height.toFixed(1)} m` : '--'}
        />
        <DataCell
          label="Periodo"
          value={wave && wave.period != null ? `${wave.period.toFixed(0)} s` : '--'}
        />
        <DataCell
          label="Dir onda"
          value={wave && wave.dir != null ? cardinal(wave.dir) : '--'}
        />
        <div className="border border-line bg-panel px-2 py-1">
          <div className="label">Barometro</div>
          <div className="text-sm font-bold text-paper tabular-nums">
            {pressureValue != null ? `${pressureValue.toFixed(0)}` : '--'}
            <span className="text-[calc(9px*var(--fs))] text-fog"> hPa </span>
            <span style={{ color: trend.color }}>{trend.glyph}</span>
          </div>
        </div>
        <DataCell
          label="Alba / Tram."
          value={sun ? `${fmtClock(sun.sunrise)} ${fmtClock(sun.sunset)}` : '--'}
        />
        <DataCell
          label="Luna"
          value={moon ? `${moon.emoji} ${moon.name}` : '--'}
        />
      </div>
    </>
  )

  return (
    <div className="flex h-full flex-col border-r border-line bg-abyss">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="text-sm font-bold tracking-[0.3em] text-phos">TIMONE</span>
        <span className="flex items-center gap-1.5">
          <Satellite size={14} className={gpsOk ? 'text-phos' : 'text-danger'} />
          <span className={`label ${gpsOk ? '!text-phos' : '!text-danger'}`}>
            {gpsOk ? (geo.source === 'boat' ? 'GPS BARCA' : 'GPS FIX') : 'NO GPS'}
          </span>
        </span>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Con il dito sui grafici: bussola e riquadri dell'ora scelta al posto di SOG, COG e
          posizione, fermi in alto mentre si scorre */}
      {hoverLabel && (
        <div className="absolute inset-x-0 top-0 z-20 border-b border-phos/40 bg-abyss pb-2 shadow-lg">
          <div className="px-3 py-1.5">
            <WindCompass wind={wind} wave={wave} />
          </div>
          {boxes}
        </div>
      )}
      <div className="flex gap-1.5 p-1.5">
        <BigValue
          label="SOG"
          value={geo.sog != null ? geo.sog.toFixed(1) : '--'}
          unit="kn"
        />
        <BigValue
          label="COG"
          value={geo.cog != null ? formatDeg(geo.cog) : '---'}
          unit="°"
        />
      </div>

      <Position geo={geo} gpsOk={gpsOk} />
      <BoatInstruments data={boatData} depthLive={depthLive} />

      <div className="panel-scroll min-h-0 flex-1">
        <div className="px-3 py-2">
          <WindCompass wind={wind} wave={wave} />
        </div>

        {boxes}

        <div className="mt-3 border-t border-line px-1.5 pb-3 pt-2">
          <ForecastChart hourly={hourly} hoverMs={hoverMs} onHover={onHover} />
        </div>
        <div className="border-t border-line px-1.5 pb-3 pt-2">
          <CurrentChart hourly={hourly} hoverMs={hoverMs} onHover={onHover} />
        </div>
        <div className="border-t border-line px-1.5 pb-4 pt-2">
          <BaroChart baro={baro} hoverMs={hoverMs} onHover={onHover} />
        </div>
      </div>
      </div>
    </div>
  )
}
