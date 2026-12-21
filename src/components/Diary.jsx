import { useEffect, useRef, useState } from 'react'
import { BookOpen, Camera, ChevronLeft, ChevronRight, Download, Eye, EyeOff, FileUp, Map as MapIcon, Trash2 } from 'lucide-react'
import { cardinal } from '../lib/geo.js'
import { LOG_V, missingDiary, okta, trendSign, tripTitle, visText, weatherText } from '../lib/diary.js'
import { downloadFile, trackToGPX } from '../lib/route.js'
import { getTrack } from '../lib/trackStore.js'
import { fmtDuration } from '../lib/trackStats.js'
import { cruiseDates, cruiseName, cruiseTrips, engineHours, engineReading, suggestCruise } from '../lib/cruise.js'
import { engineFromModes, modeLabel } from '../lib/sailMode.js'
import DiaryPhotos from './DiaryPhotos.jsx'
import { importLogbook } from '../lib/logbookImport.js'
import { useAppStore } from '../store/useAppStore.js'

/*
 * Diario di bordo: l'elenco delle navigazioni per anno e la pagina di ognuna
 * (orari, miglia, meteo lungo la rotta, ore motore, equipaggio, note), con la
 * traccia sulla carta. Posti e meteo si completano da soli quando c'è rete.
 */

const fileName = (name) => `${name.replace(/[^\w\-àèéìòù ]+/gi, '').trim().replace(/\s+/g, '-') || 'traccia'}.gpx`
const comma = (v, d = 1) => v.toFixed(d).replace('.', ',')
const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
const fmtDay = (ms, opts) => new Date(ms).toLocaleDateString('it-IT', opts)
const btn = 'flex flex-1 items-center justify-center gap-1.5 border py-3 text-[calc(11px*var(--fs))] font-bold tracking-[0.12em] active:opacity-70'

// Completa le navigazioni a cui mancano posti o meteo, una alla volta
function useFill(track) {
  const marks = useAppStore((s) => s.marks)
  const tried = useRef(new Set())
  const busy = useRef(false)
  const [filling, setFilling] = useState(null)
  const todo = track.saved.find((t) => !tried.current.has(t.id) && (t.diary?.from === undefined || t.diary?.to === undefined || !t.diary?.logDone || t.diary?.logV !== LOG_V))
  useEffect(() => {
    if (!todo || busy.current || !navigator.onLine) return
    busy.current = true
    tried.current.add(todo.id)
    setFilling(todo.id)
    getTrack(todo.id)
      .then((t) => t && missingDiary(t, marks))
      .then((r) => r && Object.keys(r.patch).length && track.updateDiary(todo.id, r.patch))
      .catch(() => {})
      .finally(() => {
        busy.current = false
        setFilling(null)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo?.id, filling])
  return filling
}

// Campo che si salva da solo: uscendo, e mentre si scrive dopo una pausa
export function Field({ label, value, onSave, multiline, placeholder, inputMode, rows = 4 }) {
  const [text, setText] = useState(value ?? '')
  const dirty = useRef(false)
  const latest = useRef({})
  latest.current = { text, onSave }
  useEffect(() => {
    if (!dirty.current) setText(value ?? '')
  }, [value])
  const save = () => {
    if (!dirty.current) return
    dirty.current = false
    latest.current.onSave(latest.current.text.trim())
  }
  useEffect(() => {
    if (!dirty.current) return undefined
    const t = setTimeout(save, 1200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  // Chiudendo la pagina a metà parola non si perde niente
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => save(), [])
  const props = {
    value: text,
    placeholder,
    inputMode,
    onChange: (e) => {
      dirty.current = true
      setText(e.target.value)
    },
    onBlur: save,
    className: 'w-full border border-line bg-panel px-2 py-2 text-[16px] text-paper placeholder:text-fog-dim focus:border-phos focus:outline-none',
  }
  return (
    <label className="block min-w-0">
      <span className="label block pb-0.5">{label}</span>
      {multiline ? <textarea rows={rows} {...props} /> : <input type="text" {...props} />}
    </label>
  )
}

function Stat({ label, value, unit }) {
  return (
    <div className="border border-line bg-panel px-2 py-1">
      <div className="label">{label}</div>
      <div className="text-[calc(17px*var(--fs))] font-bold tabular-nums text-paper">
        {value}
        {unit && <span className="text-[calc(10px*var(--fs))] font-normal text-fog"> {unit}</span>}
      </div>
    </div>
  )
}

// "44°16,2′N 9°23,4′E", corto come sul giornale di bordo
const dm = (v, pos, neg) => {
  const a = Math.abs(v)
  const d = Math.floor(a)
  return `${d}°${comma((a - d) * 60)}′${v >= 0 ? pos : neg}`
}

function WeatherLog({ log }) {
  const cell = 'px-1 py-1 text-right tabular-nums'
  const from = (d) => (d != null ? cardinal(d) : '')
  const air = (s) =>
    [
      s.lat != null && `${dm(s.lat, 'N', 'S')} ${dm(s.lon, 'E', 'O')}`,
      s.temp != null && `${s.temp} °C`,
      s.hum != null && `umidità ${s.hum}%`,
      s.vis != null && `vis. ${visText(s.vis)}`,
      s.cloud != null && `nuvole ${okta(s.cloud)}`,
      s.trend != null && `pressione ${s.trend > 0 ? '+' : ''}${comma(s.trend)} hPa in 3 h`,
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <>
      <table className="w-full border border-line bg-panel text-[calc(10.5px*var(--fs))] text-paper">
        <thead>
          <tr className="border-b border-line text-fog">
            <th className="px-1 py-1 text-left font-normal">Ora</th>
            <th className={`${cell} font-normal`}>Barca</th>
            <th className={`${cell} font-normal`}>Vento kn</th>
            <th className={`${cell} font-normal`}>Onda m</th>
            <th className={`${cell} font-normal`}>Corr. kn</th>
            <th className={`${cell} font-normal`}>hPa</th>
          </tr>
        </thead>
        {log.map((s) => (
          <tbody key={s.t} className="border-b border-line last:border-0">
            <tr>
              <td className="px-1 pt-1 tabular-nums">{hhmm(s.t)}</td>
              <td className={`${cell} pb-0`}>
                {s.sog != null ? (
                  <>
                    {s.cog != null ? `${String(s.cog).padStart(3, '0')}° ` : ''}
                    <b>{comma(s.sog)}</b>
                  </>
                ) : (
                  '--'
                )}
              </td>
              <td className={`${cell} pb-0`}>
                <b>{s.wind ?? '--'}</b>
                {s.gust > s.wind + 2 ? ` (${s.gust})` : ''} {from(s.dir)}
                {s.src === 'bordo' ? '*' : ''}
              </td>
              <td className={`${cell} pb-0`}>
                <b>{s.wave != null ? comma(s.wave) : '--'}</b> {from(s.waveDir)}
              </td>
              <td className={`${cell} pb-0 whitespace-nowrap`}>
                <b>{s.cur != null ? comma(s.cur) : '--'}</b> {s.cur >= 0.1 && s.curDir != null ? `→${cardinal(s.curDir)}` : ''}
              </td>
              <td className={`${cell} pb-0`}>
                {s.hPa ?? '--'}
                {s.trend != null ? ` ${trendSign(s.trend)}` : ''}
              </td>
            </tr>
            <tr>
              <td colSpan={6} className="px-1 pb-1 text-[calc(9.5px*var(--fs))] leading-snug text-fog tabular-nums">
                {air(s)}
              </td>
            </tr>
          </tbody>
        ))}
      </table>
      <div className="pt-1 text-[calc(9px*var(--fs))] leading-snug text-fog">
        Barca: rotta e velocità dalla traccia. {log.some((s) => s.src === 'bordo') ? '* vento misurato a bordo, il resto dalle previsioni' : log.some((s) => s.src === 'logbook') ? 'Vento, nuvole, aria e pressione dal Logbook dove c’erano, il resto dalle previsioni' : 'Meteo dalle previsioni'} nel punto dove eri. Vento (raffiche) e onda: da dove vengono; corrente: verso dove va. Tendenza: + in aumento, = stazionaria, − in calo.
      </div>
    </>
  )
}

function Trip({ t, track, filling, onBack, onMap, back }) {
  const [confirm, setConfirm] = useState(false)
  const d = t.diary || {}
  const save = (key) => (text) => track.updateDiary(t.id, { [key]: text })
  // Ore motore alla partenza: quelle dell'arrivo della navigazione prima
  const before = track.saved.find((x) => x.start < t.start && engineReading(x.diary?.oreFine) != null)
  const eh = engineHours(d)
  // Dall'andatura: il contaore all'arrivo, se si sa quello della partenza
  const run = engineFromModes(d.modeMs)
  const startReading = engineReading(d.oreInizio) ?? engineReading(before?.diary?.oreFine)
  const endGuess = run != null && startReading != null ? comma(startReading + run) : ''
  const gpx = async () => {
    const full = await track.getFull(t.id)
    if (full) downloadFile(fileName(tripTitle(full)), trackToGPX(full.segments, tripTitle(full)))
  }
  return (
    <div className="space-y-2.5">
      <button type="button" onClick={onBack} className="-ml-1 flex items-center py-1.5 text-[calc(11px*var(--fs))] font-bold tracking-widest text-phos">
        <ChevronLeft size={18} /> {back}
      </button>
      <div>
        <div className="text-[calc(17px*var(--fs))] font-bold leading-tight text-paper">{tripTitle(t)}</div>
        <div className="text-[calc(11px*var(--fs))] text-fog first-letter:uppercase">
          {fmtDay(t.start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        </div>
      </div>
      <button type="button" onClick={() => onMap(t.id)} className={`${btn} w-full border-phos bg-phos/10 text-phos`}>
        <MapIcon size={15} /> MOSTRA LA TRACCIA SULLA CARTA
      </button>
      <div className="grid grid-cols-3 gap-1.5">
        <Stat label="Partenza" value={hhmm(t.start)} />
        <Stat label="Arrivo" value={hhmm(t.end ?? t.start)} />
        <Stat label="Durata" value={fmtDuration((t.end ?? t.start) - t.start)} />
        <Stat label="Miglia" value={t.stats ? comma(t.stats.distanceNm) : '--'} />
        <Stat label="Media" value={t.stats ? comma(t.stats.avgKn) : '--'} unit="kn" />
        <Stat label="Max" value={t.stats ? comma(t.stats.maxKn) : '--'} unit="kn" />
      </div>
      {d.modeMs && (
        <div className="border border-line bg-panel px-2 py-1.5 text-[calc(10.5px*var(--fs))] leading-relaxed text-paper">
          <div className="label">Andatura</div>
          <div className="tabular-nums">
            Vela {fmtDuration(d.modeMs.vela)} · Vela + motore {fmtDuration(d.modeMs.mix)} · Motore {fmtDuration(d.modeMs.motore)}
            {run != null && <b> · ore motore {comma(run)}</b>}
          </div>
          {d.modes?.length > 1 && (
            <div className="text-[calc(9.5px*var(--fs))] tabular-nums text-fog">
              {d.modes.map((x, i) => `${hhmm(i === 0 ? t.start : x.t)} ${modeLabel(x.m).toLowerCase()}`).join(' → ')}
            </div>
          )}
        </div>
      )}
      <div>
        <div className="label pb-1">Meteo lungo la rotta</div>
        {d.log?.length ? (
          <WeatherLog log={d.log} />
        ) : (
          <div className="text-[calc(10px*var(--fs))] text-fog">
            {filling === t.id ? 'Lo sto cercando…' : d.logDone ? 'Non disponibile per questa navigazione.' : 'Non ancora arrivato: si completa da solo quando c’è rete.'}
          </div>
        )}
        {d.log?.length > 0 && !d.logDone && d.log.some((s) => s.src === 'logbook') && (
          <div className="pt-1 text-[calc(9px*var(--fs))] text-fog">{filling === t.id ? 'Completo onde e meteo…' : 'Onde e meteo che mancano arrivano da soli quando c’è rete.'}</div>
        )}
      </div>
      {d.events?.length > 0 && (
        <div>
          <div className="label pb-1">Annotazioni del Logbook</div>
          <div className="border border-line bg-panel px-2 py-1 text-[calc(10.5px*var(--fs))] leading-relaxed text-paper">
            {d.events.map((e) => (
              <div key={e.t}>
                <span className="tabular-nums text-fog">{hhmm(e.t)}</span> {e.text}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <Field key={`${t.id}f`} label="Da" value={d.from} onSave={save('from')} placeholder={filling === t.id ? 'Cerco…' : ''} />
        <Field key={`${t.id}t`} label="A" value={d.to} onSave={save('to')} placeholder={filling === t.id ? 'Cerco…' : ''} />
        <Field key={`${t.id}a`} label="Motore h, partenza" value={d.oreInizio} onSave={save('oreInizio')} inputMode="decimal" placeholder={before ? `${before.diary.oreFine}` : ''} />
        <Field key={`${t.id}b`} label={`Motore h, arrivo${eh != null ? ` (${comma(eh)})` : ''}`} value={d.oreFine} onSave={save('oreFine')} inputMode="decimal" placeholder={endGuess} />
      </div>
      <Field key={`${t.id}c`} label="Equipaggio" value={d.crew} onSave={save('crew')} />
      <Field key={`${t.id}n`} label="Note" value={d.notes} onSave={save('notes')} multiline placeholder="Vele, ancoraggi, imprevisti, incontri…" />
      <DiaryPhotos track={track} trips={[t]} fixed />
      <div className="flex gap-1.5 pb-2">
        <button type="button" onClick={gpx} className={`${btn} border-line text-paper`}>
          <Download size={14} /> GPX
        </button>
        {confirm ? (
          <button
            type="button"
            onClick={() => {
              track.remove(t.id)
              onBack()
            }}
            className={`${btn} border-danger bg-danger text-white`}
          >
            SICURO? ELIMINA
          </button>
        ) : (
          <button type="button" onClick={() => setConfirm(true)} className={`${btn} border-line text-danger`}>
            <Trash2 size={14} /> ELIMINA
          </button>
        )}
      </div>
    </div>
  )
}

// Navigazioni dal CSV dell'app Logbook
function LogbookImport({ track }) {
  const ref = useRef(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setMsg(null)
    try {
      const n = await importLogbook(file)
      await track.reload()
      setMsg(
        [
          n.added ? `${n.added} ${n.added === 1 ? 'navigazione importata' : 'navigazioni importate'}` : 'Nessuna navigazione nuova',
          n.already && `${n.already} c’${n.already === 1 ? 'era' : 'erano'} già`,
          n.short && `${n.short} troppo ${n.short === 1 ? 'corta' : 'corte'}, ${n.short === 1 ? 'saltata' : 'saltate'}`,
        ]
          .filter(Boolean)
          .join(' · ') + (n.added ? '. Luoghi, onde e meteo si completano da soli con il diario aperto e la rete: qualche secondo per navigazione.' : '.')
      )
    } catch (err) {
      setMsg(err.message || 'File non letto')
    }
    setBusy(false)
  }
  return (
    <div className="pt-4">
      <button type="button" disabled={busy} onClick={() => ref.current?.click()} className={`${btn} w-full border-line text-fog disabled:opacity-50`}>
        <FileUp size={15} /> {busy ? 'IMPORTO…' : 'IMPORTA DA LOGBOOK (CSV)'}
      </button>
      <input ref={ref} type="file" accept=".csv,text/csv,text/comma-separated-values,text/plain" onChange={pick} className="hidden" aria-label="File CSV di Logbook" />
      {msg && <div className="pt-1 text-[calc(10px*var(--fs))] leading-snug text-phos">{msg}</div>}
    </div>
  )
}

export default function Diary({ track, openId, onOpen }) {
  const filling = useFill(track)
  const requestFit = useAppStore((s) => s.requestFit)
  const setActiveDrawer = useAppStore((s) => s.setActiveDrawer)
  const cruises = useAppStore((s) => s.cruises)
  const cruise = useAppStore((s) => s.cruises.find((c) => c.id === s.cruiseId))
  const saveCruise = useAppStore((s) => s.saveCruise)
  const setCruiseId = useAppStore((s) => s.setCruiseId)
  const { saved, shownIds } = track
  const newCruise = () => {
    const c = suggestCruise(saved)
    saveCruise(c)
    setCruiseId(c.id)
  }

  const onMap = async (id) => {
    const t = await track.showOnly(id)
    const pts = t?.segments.flat().map((p) => [p[0], p[1]]) || []
    if (!pts.length) return
    requestFit(pts)
    setActiveDrawer(null)
  }

  const open = openId && saved.find((t) => t.id === openId)
  if (open) return <Trip key={open.id} t={open} track={track} filling={filling} onBack={() => onOpen(null)} onMap={onMap} back={cruise ? cruiseName(cruise).toLocaleUpperCase('it-IT') : 'DIARIO'} />

  const years = new Map()
  for (const t of saved) {
    const y = new Date(t.start).getFullYear()
    if (!years.has(y)) years.set(y, [])
    years.get(y).push(t)
  }
  return (
    <div>
      {saved.length === 0 && (
        <div className="text-[calc(11px*var(--fs))] leading-relaxed text-fog">
          Il diario è vuoto. Registra una navigazione: quando la fermi diventa una pagina con traccia, miglia, orari e meteo.
        </div>
      )}
      {saved.length > 0 && (
        <div className="pb-4">
          {cruises.map((c) => {
            const list = cruiseTrips(c, saved)
            const photos = list.reduce((a, t) => a + (t.diary?.photos?.length || 0), 0)
            return (
              <button key={c.id} type="button" onClick={() => setCruiseId(c.id)} className="mb-1.5 flex w-full items-center gap-2.5 border border-line bg-panel px-2.5 py-2.5 text-left active:opacity-70">
                <BookOpen size={18} className="flex-none text-phos" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[calc(12px*var(--fs))] font-bold text-paper">{cruiseName(c)}</span>
                  <span className="block text-[calc(10px*var(--fs))] tabular-nums text-fog">
                    {c.title ? `${cruiseDates(c)} · ` : ''}
                    {list.length} {list.length === 1 ? 'navigazione' : 'navigazioni'} · {photos} foto
                  </span>
                </span>
                <ChevronRight size={16} className="flex-none text-fog" />
              </button>
            )
          })}
          <button type="button" onClick={newCruise} className={`${btn} w-full border-phos bg-phos/10 text-phos`}>
            <BookOpen size={15} /> NUOVO LIBRO DI CROCIERA
          </button>
        </div>
      )}
      {[...years].map(([y, list]) => {
        const nm = list.reduce((a, t) => a + (t.stats?.distanceNm || 0), 0)
        const under = list.reduce((a, t) => a + (t.stats?.movingMs || 0), 0)
        const eng = list.reduce((a, t) => a + (engineHours(t.diary) || 0), 0)
        return (
          <div key={y} className="pb-3">
            <div className="flex items-baseline justify-between border-b border-line pb-1">
              <span className="text-[calc(15px*var(--fs))] font-bold text-paper">{y}</span>
              <span className="text-[calc(10px*var(--fs))] tabular-nums text-fog">
                {list.length} {list.length === 1 ? 'uscita' : 'uscite'} · {Math.round(nm)} nm · {Math.round(under / 3600000)} h in moto{eng ? ` · ${comma(eng)} h motore` : ''}
              </span>
            </div>
            {list.map((t) => (
              <div key={t.id} className="flex items-stretch border-b border-line">
                <button type="button" onClick={() => onOpen(t.id)} className="flex min-w-0 flex-1 items-center gap-2.5 py-2 text-left active:opacity-70">
                  <span className="w-9 flex-none text-center">
                    <span className="block text-[calc(17px*var(--fs))] font-bold leading-none text-paper tabular-nums">{new Date(t.start).getDate()}</span>
                    <span className="label">{fmtDay(t.start, { month: 'short' })}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[calc(12px*var(--fs))] font-bold text-paper">{tripTitle(t)}</span>
                    <span className="block text-[calc(10px*var(--fs))] tabular-nums text-fog">
                      {t.diary?.photos?.length > 0 && (
                        <>
                          <Camera size={11} className="mb-0.5 mr-0.5 inline" />
                          {t.diary.photos.length} ·{' '}
                        </>
                      )}
                      {t.stats ? `${comma(t.stats.distanceNm)} nm · ${fmtDuration(t.stats.durationMs)} · media ${comma(t.stats.avgKn)} kn` : hhmm(t.start)}
                    </span>
                    {t.diary?.log?.length > 0 && <span className="block truncate text-[calc(10px*var(--fs))] text-fog-dim">{weatherText(t.diary.log)}</span>}
                  </span>
                  <ChevronRight size={16} className="flex-none text-fog" />
                </button>
                <button
                  type="button"
                  title={shownIds[t.id] ? 'Nascondi dalla carta' : 'Mostra sulla carta'}
                  onClick={() => track.toggleShown(t.id)}
                  className={`flex w-10 flex-none items-center justify-center ${shownIds[t.id] ? 'text-phos' : 'text-fog'}`}
                >
                  {shownIds[t.id] ? <Eye size={17} /> : <EyeOff size={17} />}
                </button>
              </div>
            ))}
          </div>
        )
      })}
      <LogbookImport track={track} />
    </div>
  )
}
