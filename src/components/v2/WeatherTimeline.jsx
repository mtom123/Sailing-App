import { useEffect, useRef } from 'react'
import { useAppFields, useAppStore } from '../../store/useAppStore.js'
import { startPlayLog } from '../../lib/playLog.js'
import { CloudRain, Play, Pause, SkipBack, SkipForward, Clock } from 'lucide-react'

/*
 * Cursore del tempo di frecce, correnti e pioggia. Due scale: da 12 ore fa a
 * tre giorni, o (con la pioggia accesa) da un'ora fa a sei ore avanti a passi
 * di dieci minuti: un temporale si segue lì, su tre giorni sarebbe un pixel.
 */
const LONG = { min: -12, max: 72, step: 0.5, jump: 1, ticks: [-12, 0, 12, 24, 36, 48, 60, 72] }
const FINE = { min: -1, max: 6, step: 1 / 6, jump: 1 / 6, ticks: [-1, 0, 1, 2, 3, 4, 5, 6] }
const MAX_HOLD_MS = 12000 // senza che arrivi niente
const FINE_SPEED = 0.5 // ore al secondo nel PLAY della scala fine
const SPEEDS = [1, 2, 4] // ore al secondo su tre giorni: 72, 36 e 18 secondi in tutto
const MIN_STEP_MS = 30 // una trentina di passi al secondo: di più costa e non si vede
const MAX_STEP_MS = 100 // se l'iPad resta indietro il cursore rallenta, non salta

const RAIN_KIND = {
  radar: 'RADAR',
  nowcast: 'STIMA DAL RADAR',
  model: 'PREVISIONE',
  none: 'NON ARRIVATA',
  beyond: 'FINE PREVISIONE',
  past: 'RADAR: SOLO 2 ORE',
  loading: 'CARICO…',
}

function RainStrip({ info }) {
  const kind = info?.kind || 'loading'
  return (
    <div className="flex items-center gap-2.5 whitespace-nowrap pb-1 text-[calc(11px*var(--fs))]">
      <CloudRain size={14} className="flex-none text-phos" />
      <span className="min-w-0 truncate">
        <b className="text-paper">{info?.here?.text || 'Cerco la pioggia qui attorno…'}</b>
        {info?.motion && <span className="pl-2.5 text-fog">{info.motion}</span>}
      </span>
      <span className={`ml-auto flex-none rounded px-1.5 py-0.5 text-[calc(9px*var(--fs))] font-bold tracking-wider ${kind === 'radar' ? 'bg-phos/15 text-phos' : kind === 'none' || kind === 'beyond' ? 'bg-warn/15 text-warn' : 'bg-raised text-fog'}`}>
        {info?.waiting ? `CARICO${info.progress ? ` ${info.progress.done}/${info.progress.total}` : '…'}` : RAIN_KIND[kind]}
      </span>
      {/* Stessi colori per radar e previsione */}
      <span title="Dalla pioggia debole alla forte" className="flex-none">
        <span className="block h-2 w-14 rounded-sm" style={{ background: 'linear-gradient(90deg,#CEC5AE,#88D1E8,#1E96C8,#004B73,#FFE23C,#FF9614,#F02D14)' }} />
      </span>
    </div>
  )
}

function fmtLabel(offsetH) {
  if (offsetH === 0) return 'ORA'
  const sign = offsetH > 0 ? '+' : ''
  const abs = Math.abs(offsetH)
  if (abs < 24) return `${sign}${offsetH}h`
  const d = Math.floor(abs / 24)
  const h = abs % 24
  return h === 0 ? `${sign}${d}g` : `${sign}${d}g${h}h`
}

const TIME = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' })
const DATE = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'short' })

function fmtTime(offsetH) {
  const ms = Date.now() + offsetH * 3600 * 1000
  return TIME.format(ms)
}

function fmtDate(offsetH) {
  const ms = Date.now() + offsetH * 3600 * 1000
  return DATE.format(ms)
}

export default function WeatherTimeline() {
  const { timeOffset, setTimeOffset, isPlaying, setIsPlaying, playSpeed, setPlaySpeed, rainInfo, rainFine, setRainFine } = useAppFields('timeOffset', 'setTimeOffset', 'isPlaying', 'setIsPlaying', 'playSpeed', 'setPlaySpeed', 'rainInfo', 'rainFine', 'setRainFine')
  const rainOn = useAppStore((s) => s.layers.rain)
  const fine = rainOn && rainFine
  const { min, max, step, jump, ticks } = fine ? FINE : LONG
  const snap = (h) => Math.max(min, Math.min(max, Math.round(h / jump) * jump))
  const rafRef = useRef(null)
  const lastTickRef = useRef(0)

  // Play animation
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      return undefined
    }
    lastTickRef.current = performance.now()
    let held = 0
    let heldAt = -1 // ore arrivate all'ultimo controllo
    const { timeOffset: from, layers } = useAppStore.getState()
    const log = layers.rain ? startPlayLog({ speed: fine ? FINE_SPEED : playSpeed, from, layers: Object.keys(layers).filter((k) => layers[k]) }) : null
    const tick = (now) => {
      const dt = now - lastTickRef.current
      if (dt < MIN_STEP_MS) {
        rafRef.current = requestAnimationFrame(tick)
        return
      }
      lastTickRef.current = now
      // playSpeed = ore per secondo. L'ora si rilegge ogni volta dallo store:
      // quella della chiusura resterebbe ferma (prima il PLAY non avanzava)
      // La pioggia di quell'ora sta arrivando: il PLAY aspetta, ma non per sempre
      const st = useAppStore.getState()
      log?.frame(st.timeOffset, !!st.rainInfo?.waiting, st.rainInfo?.progress)
      if (st.layers.rain && st.rainInfo?.waiting) {
        const done = st.rainInfo.progress?.done ?? -1
        held = done !== heldAt ? 0 : held + dt
        heldAt = done
        if (held < MAX_HOLD_MS) {
          rafRef.current = requestAnimationFrame(tick)
          return
        }
      } else held = 0
      const next = st.timeOffset + (Math.min(dt, MAX_STEP_MS) / 1000) * (fine ? FINE_SPEED : playSpeed)
      setTimeOffset(Math.min(max, next))
      if (next >= max) {
        setIsPlaying(false)
        return
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      log?.end(useAppStore.getState().timeOffset)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, playSpeed, fine])

  const pct = (h) => Math.max(0, Math.min(100, ((h - min) / (max - min)) * 100))
  const progress = pct(timeOffset)
  // Dalla scala lunga a quella fine: un'ora fuori scala torna ad adesso
  const toggleScale = () => {
    if (!fine && (timeOffset < FINE.min || timeOffset > FINE.max)) setTimeOffset(0)
    setRainFine(!rainFine)
  }
  // In fondo alla corsa PLAY ricomincia
  const togglePlay = () => {
    if (!isPlaying && timeOffset >= max - 0.01) setTimeOffset(fine ? min : 0)
    setIsPlaying(!isPlaying)
  }

  return (
    <div className={`glass-strong border-t border-line px-3 ${rainOn ? 'py-1.5' : 'py-2.5'}`}>
    {rainOn && <RainStrip info={rainInfo} />}
    <div className="flex items-center gap-3">
      {/* Play controls */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          title={fine ? 'Indietro 10 minuti' : 'Indietro 1h'}
          onClick={() => setTimeOffset(snap(timeOffset - jump))}
          className="touch rounded-md hover:bg-raised text-fog hover:text-paper p-1.5"
        >
          <SkipBack size={16} />
        </button>
        <button
          type="button"
          title={isPlaying ? 'Pausa' : 'Play animazione'}
          onClick={togglePlay}
          className="touch rounded-md bg-phos/15 border border-phos/50 text-phos hover:bg-phos/25 p-1.5"
        >
          {isPlaying ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button
          type="button"
          title={fine ? 'Avanti 10 minuti' : 'Avanti 1h'}
          onClick={() => setTimeOffset(snap(timeOffset + jump))}
          className="touch rounded-md hover:bg-raised text-fog hover:text-paper p-1.5"
        >
          <SkipForward size={16} />
        </button>
      </div>

      {/* Time display */}
      <div className="flex flex-col min-w-[100px]">
        <div className="flex items-center gap-1.5 text-paper font-mono">
          <Clock size={12} className="text-phos" />
          <span className="text-sm font-bold">{fmtTime(timeOffset)}</span>
        </div>
        <div className="label">{fmtDate(timeOffset)}</div>
      </div>

      {/* Scrubber */}
      <div className="flex-1 relative h-9">
        {/* Tick marks */}
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
          <div className="relative h-1.5 rounded-full bg-line">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-phos/40"
              style={{ width: `${progress}%` }}
            />
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-10"
              style={{ left: `${progress}%` }}
            >
              <div className="w-5 h-5 rounded-full bg-phos border-2 border-abyss shadow-[0_0_12px_rgba(94,230,200,0.5)]" />
            </div>
          </div>
        </div>
        {/* Etichette: ognuna sotto la sua ora */}
        {ticks.map((t) => (
          <span
            key={t}
            className={`absolute bottom-0 whitespace-nowrap text-[calc(9px*var(--fs))] ${t === 0 ? 'font-bold text-phos' : 'text-fog-dim'}`}
            style={{ left: `${pct(t)}%`, transform: `translateX(${t === min ? '0' : t === max ? '-100%' : '-50%'})` }}
          >
            {fmtLabel(t)}
          </span>
        ))}
        {/* Hidden range for accessibility / drag */}
        <input
          type="range"
          aria-label="Ora da guardare"
          min={min}
          max={max}
          step={step}
          value={Math.max(min, Math.min(max, timeOffset))}
          // Vicino ad ORA si aggancia: tornarci col dito è facile
          onChange={(e) => {
            const h = Number(e.target.value)
            setTimeOffset(Math.abs(h) < step * 0.75 ? 0 : h)
          }}
          className="absolute inset-0 w-full opacity-0 cursor-pointer"
        />
      </div>

      {rainOn && (
        <button
          type="button"
          title={fine ? 'Guarda fino a tre giorni' : 'Guarda le prossime sei ore'}
          onClick={toggleScale}
          className="touch flex-none whitespace-nowrap rounded-md border border-phos/50 bg-phos/15 px-2 py-1.5 text-[calc(10px*var(--fs))] font-bold text-phos"
        >
          {fine ? '3 GIORNI' : '6 ORE'}
        </button>
      )}

      {/* Play speed */}
      {!fine && <div className="flex items-center gap-1">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setPlaySpeed(s)}
            className={`rounded-md px-2 py-1 text-[calc(10px*var(--fs))] font-mono font-bold transition-all ${
              playSpeed === s
                ? 'bg-phos/15 text-phos border border-phos/50'
                : 'text-fog hover:text-paper border border-transparent'
            }`}
          >
            {s}×
          </button>
        ))}
      </div>}
    </div>
    </div>
  )
}
