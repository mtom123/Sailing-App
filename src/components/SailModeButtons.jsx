import { MODES } from '../lib/sailMode.js'

/*
 * I tre pulsanti dell'andatura: vela, vela + motore, motore. Quello scelto
 * resta acceso; toccarne un altro segna il cambio con l'ora.
 * big: la domanda alla partenza; compact: la fila sempre sulla carta.
 */
export default function SailModeButtons({ mode, onMode, big = false, compact = false }) {
  const size = big ? 'min-h-[52px] text-[calc(12px*var(--fs))]' : compact ? 'min-h-[40px] text-[calc(10px*var(--fs))]' : 'min-h-[44px] text-[calc(10.5px*var(--fs))]'
  return (
    <div className={`flex ${compact ? 'gap-1' : 'gap-1.5'}`}>
      {MODES.map((m) => {
        const on = mode === m.id
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={on}
            onClick={() => onMode(m.id)}
            className={`flex flex-1 items-center justify-center border px-1 text-center font-bold leading-tight tracking-[0.1em] active:opacity-70 ${size} ${
              on ? 'border-phos bg-phos text-[#0a1620]' : compact ? 'border-transparent bg-transparent text-fog' : 'border-line bg-panel text-paper'
            }`}
          >
            {m.label}
          </button>
        )
      })}
    </div>
  )
}
