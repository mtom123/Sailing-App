import { useEffect, useRef, useState } from 'react'
import { Circle, Pause, Play, Square } from 'lucide-react'
import Cruise from './Cruise.jsx'
import Diary from './Diary.jsx'
import { useAppFields, useAppStore } from '../store/useAppStore.js'
import { fmtDuration } from '../lib/trackStats.js'
import { currentMode, modeTimes } from '../lib/sailMode.js'
import SailModeButtons from './SailModeButtons.jsx'
import EngineTest from './EngineTest.jsx'

/*
 * Scheda DIARIO: registra / pausa / riprendi / stop, la partenza automatica e
 * sotto le navigazioni salvate (Diary.jsx). Fermata una registrazione si apre
 * subito la sua pagina, per le note.
 */

function Stat({ label, value, unit, accent }) {
  return (
    <div className="border border-line bg-panel px-2 py-1.5">
      <div className="label">{label}</div>
      <div className={`text-xl font-bold tabular-nums ${accent ? 'text-phos' : 'text-paper'}`}>
        {value}
        {unit && <span className="text-[calc(10px*var(--fs))] text-fog"> {unit}</span>}
      </div>
    </div>
  )
}

// Quanto a vela e quanto a motore finora; le ore motore si fermano a vela
function ModeSummary({ current }) {
  if (!current.modes?.length) return null
  const ms = modeTimes(current.modes, current.segments)
  const h = (v) => fmtDuration(v)
  return (
    <div className="pt-1 text-[calc(10px*var(--fs))] tabular-nums text-fog">
      Vela {h(ms.vela)} · Vela + motore {h(ms.mix)} · Motore {h(ms.motore)} · <span className="font-bold text-paper">ore motore {h(ms.mix + ms.motore)}</span>
    </div>
  )
}

const btn = 'flex flex-1 items-center justify-center gap-1.5 border py-3 text-[calc(11px*var(--fs))] font-bold tracking-[0.15em] active:opacity-70 disabled:opacity-40'

export default function TrackPanel({ track, gpsOk }) {
  const { status, current, stats, wakeLock, lastSavedId } = track
  const { autoTrack, setAutoTrack, diaryId, setDiaryId } = useAppFields('autoTrack', 'setAutoTrack', 'diaryId', 'setDiaryId')
  const cruise = useAppStore((s) => s.cruises.find((c) => c.id === s.cruiseId))
  const [confirm, setConfirm] = useState(null) // 'discard'
  const [vibeTest, setVibeTest] = useState(false)
  const [, tick] = useState(0)

  // La durata scorre anche senza nuovi punti
  useEffect(() => {
    if (status !== 'recording') return undefined
    const id = setInterval(() => tick((n) => n + 1), 15000)
    return () => clearInterval(id)
  }, [status])

  // Appena salvata: la sua pagina
  const seen = useRef(lastSavedId)
  useEffect(() => {
    if (lastSavedId && lastSavedId !== seen.current) setDiaryId(lastSavedId)
    seen.current = lastSavedId
  }, [lastSavedId, setDiaryId])

  if (diaryId && track.saved.some((t) => t.id === diaryId)) {
    return (
      <div className="p-2">
        <Diary track={track} openId={diaryId} onOpen={setDiaryId} />
      </div>
    )
  }

  if (cruise) {
    return (
      <div className="p-2">
        <Cruise key={cruise.id} cruise={cruise} track={track} onTrip={setDiaryId} />
      </div>
    )
  }

  return (
    <div className="p-2">
      <div className="label pb-2">Diario di bordo</div>

      {/* --- Traccia in corso --------------------------------------------- */}
      {current && stats ? (
        <>
          <div className="flex items-center gap-1.5 pb-1.5 text-[calc(11px*var(--fs))] font-bold tracking-widest">
            <Circle size={10} className={status === 'recording' ? 'text-danger' : 'text-warn'} fill="currentColor" />
            <span className={status === 'recording' ? 'text-danger' : 'text-warn'}>{status === 'recording' ? 'REGISTRAZIONE' : 'IN PAUSA'}</span>
            <span className="ml-auto truncate font-normal tracking-normal text-fog">{current.name}</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Stat label="Percorse" value={stats.distanceNm.toFixed(2)} unit="nm" accent />
            <Stat label="Durata" value={fmtDuration(stats.durationMs)} />
            <Stat label="Media" value={stats.avgKn.toFixed(1)} unit="kn" />
            <Stat label="Max" value={stats.maxKn.toFixed(1)} unit="kn" />
          </div>
          <div className="mt-2">
            <div className={`label pb-1 ${currentMode(current.modes) ? '' : 'text-warn'}`}>{currentMode(current.modes) ? 'Andatura' : 'Come navighi? Scegli l’andatura'}</div>
            <SailModeButtons mode={currentMode(current.modes)} onMode={track.setMode} />
            <ModeSummary current={current} />
          </div>
          <div className="mt-2 flex gap-1.5">
            {status === 'recording' ? (
              <button type="button" onClick={track.pause} className={`${btn} border-warn bg-warn/10 text-warn`}>
                <Pause size={14} /> PAUSA
              </button>
            ) : (
              <button type="button" disabled={!gpsOk} onClick={track.resume} className={`${btn} border-phos bg-phos/10 text-phos`}>
                <Play size={14} /> RIPRENDI
              </button>
            )}
            <button type="button" onClick={track.stopAndSave} className={`${btn} border-danger bg-danger/10 text-danger`}>
              <Square size={13} /> STOP E SALVA
            </button>
          </div>
          {confirm === 'discard' ? (
            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setConfirm(null)
                  track.discard()
                }}
                className={`${btn} border-danger text-danger`}
              >
                SCARTA DAVVERO
              </button>
              <button type="button" onClick={() => setConfirm(null)} className={`${btn} border-line text-fog`}>
                ANNULLA
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirm('discard')} className="mt-1.5 w-full py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-fog">
              SCARTA TRACCIA
            </button>
          )}
          <div className="pt-1 text-[calc(9px*var(--fs))] leading-relaxed text-fog">
            {stats.points} punti · {wakeLock === 'on' ? 'schermo tenuto acceso' : 'tieni lo schermo acceso: a schermo spento il GPS si ferma'}
          </div>
        </>
      ) : (
        <>
          <button type="button" disabled={!gpsOk} onClick={track.start} className={`${btn} w-full border-phos bg-phos/10 text-phos`}>
            <Circle size={12} /> REGISTRA NAVIGAZIONE
          </button>
          <div className="pt-1 text-[calc(9px*var(--fs))] leading-relaxed text-fog">
            {gpsOk
              ? 'Segna la traccia e, ogni mezz’ora, vento, onda e corrente dove sei. Mentre registri lo schermo resta acceso.'
              : 'Richiede il fix GPS.'}
          </div>
        </>
      )}

      <button type="button" role="switch" aria-checked={autoTrack} onClick={() => setAutoTrack(!autoTrack)} className="mt-2 flex w-full items-center gap-3 border border-line bg-panel px-2 py-2 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[calc(11px*var(--fs))] font-bold text-paper">Parti da sola</span>
          <span className="block text-[calc(9px*var(--fs))] leading-snug text-fog">
            Registra quando la barca si muove e chiude dopo mezz&apos;ora ferma. Solo con TIMONE aperto sullo schermo.
          </span>
        </span>
        <span className={`flex h-6 w-11 flex-none items-center rounded-full border p-0.5 ${autoTrack ? 'justify-end border-phos bg-phos/30' : 'justify-start border-line'}`}>
          <span className={`rounded-full ${autoTrack ? 'bg-phos' : 'bg-fog'}`} style={{ width: 18, height: 18 }} />
        </span>
      </button>

      <button type="button" onClick={() => setVibeTest(!vibeTest)} className="mt-1.5 w-full py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-fog">
        {vibeTest ? 'CHIUDI LA PROVA DEL MOTORE' : 'PROVA: RICONOSCERE IL MOTORE DALLE VIBRAZIONI'}
      </button>
      {vibeTest && <EngineTest />}

      {/* --- Diario -------------------------------------------------------- */}
      <div className="label pb-1.5 pt-4">Navigazioni</div>
      <Diary track={track} openId={null} onOpen={setDiaryId} />
    </div>
  )
}
