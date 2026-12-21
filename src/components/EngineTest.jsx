import { useEffect, useRef, useState } from 'react'
import { Activity, Copy, Square, Trash2 } from 'lucide-react'
import { TEST_LABELS, askMotion, testSummary, testVerdict, watchVibration } from '../lib/engineVibe.js'

/*
 * Prova: le vibrazioni dell'iPad distinguono il motore acceso da spento?
 * Si sceglie la situazione (spento fermi, spento a vela, motore al minimo,
 * motore in navigazione) e si lascia misurare un paio di minuti per ognuna.
 * Le misure restano sull'iPad; COPIA RISULTATI le mette negli appunti, da
 * incollare in chat. Se si separano bene, la scelta dell'andatura potrà
 * cambiare da sola quando si accende o si spegne il motore.
 */

const KEY = 'timone.engineVibe'
const MAX = 3000
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || []
  } catch {
    return []
  }
}
const btn = 'flex flex-1 items-center justify-center gap-1.5 border py-2.5 text-[calc(10.5px*var(--fs))] font-bold tracking-[0.1em] active:opacity-70 disabled:opacity-40'
const n1 = (v) => (v == null ? '--' : v.toFixed(1).replace('.', ','))

export default function EngineTest() {
  const [samples, setSamples] = useState(load)
  const [kind, setKind] = useState(null) // situazione che si sta misurando
  const [live, setLive] = useState(null)
  const [state, setState] = useState('idle') // idle | on | denied | unsupported
  const [copied, setCopied] = useState(false)
  const [wipe, setWipe] = useState(false)
  const kindRef = useRef(kind)
  kindRef.current = kind
  const stop = useRef(null)

  useEffect(() => () => stop.current?.(), [])

  const begin = async () => {
    const p = await askMotion()
    if (p !== 'granted') {
      setState(p === 'unsupported' ? 'unsupported' : 'denied')
      return
    }
    setState('on')
    stop.current = watchVibration((w) => {
      setLive(w)
      if (!kindRef.current || w.n < 20) return
      setSamples((list) => {
        const next = [...list, { ...w, k: kindRef.current }].slice(-MAX)
        localStorage.setItem(KEY, JSON.stringify(next))
        return next
      })
    })
  }
  const end = () => {
    stop.current?.()
    stop.current = null
    setState('idle')
    setKind(null)
    setLive(null)
  }

  const sum = testSummary(samples)
  const verdict = testVerdict(sum)
  const text = () =>
    [
      'Prova vibrazioni motore (mg, valore efficace: 10% / mediana / 90%)',
      ...TEST_LABELS.map((l) => {
        const s = sum[l.id]
        return s.n ? `${l.label}: ${s.n} misure · sopra 3 Hz ${n1(s.low.p10)} / ${n1(s.low.med)} / ${n1(s.low.p90)} · sopra 10 Hz ${n1(s.high.p10)} / ${n1(s.high.med)} / ${n1(s.high.p90)}` : `${l.label}: nessuna misura`
      }),
      `Campionamento: ${samples.length ? Math.round(samples.reduce((a, s) => a + s.hz, 0) / samples.length) : '--'} Hz`,
      ...['low', 'high'].map((b) => {
        const v = verdict[b]
        return `${b === 'low' ? 'Sopra 3 Hz' : 'Sopra 10 Hz'}: ${v ? `spento fino a ${n1(v.top)}, acceso da ${n1(v.bottom)} → ${v.ok ? `si separano, soglia ${n1(v.threshold)}` : 'si sovrappongono'}` : 'mancano misure'}`
      }),
    ].join('\n')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text())
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="mt-2 space-y-2 border border-line bg-panel p-2">
      <div className="text-[calc(9.5px*var(--fs))] leading-snug text-fog">
        Con l&apos;iPad nel suo supporto, scegli la situazione e lascia misurare almeno due minuti per ognuna. Meglio provarle tutte e quattro, anche con un po&apos; d&apos;onda.
      </div>

      {state !== 'on' ? (
        <button type="button" onClick={begin} className={`${btn} w-full border-phos bg-phos/10 text-phos`}>
          <Activity size={14} /> INIZIA LA MISURA
        </button>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            {TEST_LABELS.map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={kind === l.id}
                onClick={() => setKind(kind === l.id ? null : l.id)}
                className={`${btn} ${kind === l.id ? 'border-phos bg-phos text-[#0a1620]' : 'border-line text-paper'}`}
              >
                {l.label}
              </button>
            ))}
          </div>
          <div className="flex items-baseline gap-3 tabular-nums text-paper">
            <span className="text-[calc(10px*var(--fs))] text-fog">adesso</span>
            <span className="text-[calc(16px*var(--fs))] font-bold">{n1(live?.low)}</span>
            <span className="text-[calc(9px*var(--fs))] text-fog">mg sopra 3 Hz</span>
            <span className="text-[calc(16px*var(--fs))] font-bold">{n1(live?.high)}</span>
            <span className="text-[calc(9px*var(--fs))] text-fog">mg sopra 10 Hz · {live?.hz ?? '--'} Hz</span>
          </div>
          <div className="text-[calc(9.5px*var(--fs))] text-fog">{kind ? `Registro: ${TEST_LABELS.find((l) => l.id === kind).label.toLowerCase()}. Tocca di nuovo per fermare.` : 'Scegli la situazione per registrare.'}</div>
          <button type="button" onClick={end} className={`${btn} w-full border-line text-fog`}>
            <Square size={12} /> FERMA LA MISURA
          </button>
        </>
      )}
      {state === 'denied' && <div className="text-[calc(10px*var(--fs))] text-warn">Permesso ai sensori di movimento negato: va dato in Impostazioni › Safari › Movimento e orientamento, poi riprova.</div>}
      {state === 'unsupported' && <div className="text-[calc(10px*var(--fs))] text-warn">Questo dispositivo non dà i sensori di movimento.</div>}

      <table className="w-full text-[calc(10px*var(--fs))] tabular-nums text-paper">
        <thead>
          <tr className="text-fog">
            <th className="text-left font-normal">Situazione</th>
            <th className="text-right font-normal">misure</th>
            <th className="text-right font-normal">&gt;3 Hz</th>
            <th className="text-right font-normal">&gt;10 Hz</th>
          </tr>
        </thead>
        <tbody>
          {TEST_LABELS.map((l) => {
            const s = sum[l.id]
            return (
              <tr key={l.id} className="border-t border-line">
                <td className="py-0.5">{l.label.toLowerCase()}</td>
                <td className="text-right">{s.n}</td>
                <td className="text-right">{s.n ? `${n1(s.low.p10)}–${n1(s.low.p90)}` : '--'}</td>
                <td className="text-right">{s.n ? `${n1(s.high.p10)}–${n1(s.high.p90)}` : '--'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {['low', 'high'].map(
        (b) =>
          verdict[b] && (
            <div key={b} className={`text-[calc(10px*var(--fs))] ${verdict[b].ok ? 'text-phos' : 'text-warn'}`}>
              {b === 'low' ? 'Sopra 3 Hz' : 'Sopra 10 Hz'}: {verdict[b].ok ? `si separano bene (soglia ${n1(verdict[b].threshold)} mg)` : 'motore acceso e spento si sovrappongono'}
            </div>
          )
      )}
      <div className="flex gap-1.5">
        <button type="button" disabled={!samples.length} onClick={copy} className={`${btn} border-line text-paper`}>
          <Copy size={13} /> {copied ? 'COPIATI' : 'COPIA RISULTATI'}
        </button>
        <button
          type="button"
          disabled={!samples.length}
          onClick={() => {
            if (!wipe) {
              setWipe(true)
              setTimeout(() => setWipe(false), 4000)
              return
            }
            localStorage.removeItem(KEY)
            setSamples([])
            setWipe(false)
          }}
          className={`${btn} ${wipe ? 'border-danger bg-danger text-white' : 'border-line text-fog'}`}
        >
          <Trash2 size={13} /> {wipe ? 'SICURO? AZZERA' : 'AZZERA'}
        </button>
      </div>
    </div>
  )
}
