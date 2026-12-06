import { Moon, Sun, Sunrise, Sunset } from 'lucide-react'
import { moonPhase, sunDay } from '../lib/sun.js'

/*
 * Schermata Sole e Luna (linguetta sotto quella del meteo): alba e tramonto di
 * oggi e domani, crepuscoli civile e nautico, quanta luce resta, e la luna con
 * la parte illuminata e i giorni alla prossima piena e alla nuova. Calcolati
 * dove si è (GPS), se no dove guarda la carta.
 */

const DAY = 86400000
const hhmm = (d) => (d ? d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '--')
const dur = (ms) => {
  if (ms == null || ms < 0) return '--'
  const m = Math.round(ms / 60000)
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}
const dayName = (ms) => new Date(ms).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' })

function Cell({ label, value, big, icon: Icon }) {
  return (
    <div className="border border-line bg-panel px-2 py-1">
      <div className="label flex items-center gap-1">
        {Icon && <Icon size={11} />}
        {label}
      </div>
      <div className={`font-bold leading-tight text-paper tabular-nums ${big ? 'text-[calc(22px*var(--fs))]' : 'text-sm'}`}>{value}</div>
    </div>
  )
}

export default function AstroPanel({ point }) {
  const now = new Date()
  const today = sunDay(now, point.lat, point.lon)
  const tomorrow = sunDay(new Date(now.getTime() + DAY), point.lat, point.lon)
  const moon = moonPhase(now)

  // Luce che resta, o quanto manca all'alba (anche quella di domani)
  let light
  if (today.sunrise && today.sunset && now >= today.sunrise && now < today.sunset) {
    light = { label: 'Luce che resta', value: dur(today.sunset - now), tone: 'text-phos' }
  } else if (today.sunrise && now < today.sunrise) {
    light = { label: "Manca all'alba", value: dur(today.sunrise - now), tone: 'text-paper' }
  } else if (tomorrow.sunrise) {
    light = { label: "Manca all'alba", value: dur(tomorrow.sunrise - now), tone: 'text-paper' }
  }
  const darkAt = today.nauticalDusk && now < today.nauticalDusk ? today.nauticalDusk : null

  return (
    <div className="flex h-full flex-col border-r border-line bg-abyss">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="whitespace-nowrap text-sm font-bold tracking-[0.2em] text-phos">SOLE E LUNA</span>
        <span className="label truncate pl-2">{point.gps ? 'dove sei' : 'centro carta'}</span>
      </div>

      <div className="panel-scroll min-h-0 flex-1 space-y-3 p-1.5">
        <section>
          <div className="label flex items-center gap-1 px-1 pb-1">
            <Sun size={12} /> Oggi · {dayName(now.getTime())}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Cell label="Alba" value={hhmm(today.sunrise)} big icon={Sunrise} />
            <Cell label="Tramonto" value={hhmm(today.sunset)} big icon={Sunset} />
          </div>
          {light && (
            <div className="mt-1.5 flex items-baseline justify-between border border-line bg-panel px-2 py-1">
              <span className="label">{light.label}</span>
              <span className={`text-[calc(18px*var(--fs))] font-bold tabular-nums ${light.tone}`}>{light.value}</span>
            </div>
          )}
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <Cell label="Crepuscolo civile" value={`${hhmm(today.civilDawn)} · ${hhmm(today.civilDusk)}`} />
            <Cell label="Crepuscolo nautico" value={`${hhmm(today.nauticalDawn)} · ${hhmm(today.nauticalDusk)}`} />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between px-1 text-[calc(10px*var(--fs))] text-fog">
            <span>Durata del giorno {dur(today.dayMs)}</span>
            {darkAt && <span>buio pieno alle {hhmm(darkAt)}</span>}
          </div>
          <div className="px-1 pt-0.5 text-[calc(9px*var(--fs))] leading-snug text-fog-dim">
            Crepuscolo civile: si legge ancora senza luci. Nautico: l'orizzonte del mare si vede ancora, ultimo momento per il
            sestante.
          </div>
        </section>

        <section className="border-t border-line pt-2">
          <div className="label px-1 pb-1">Domani</div>
          <div className="grid grid-cols-2 gap-1.5">
            <Cell label="Alba" value={hhmm(tomorrow.sunrise)} icon={Sunrise} />
            <Cell label="Tramonto" value={hhmm(tomorrow.sunset)} icon={Sunset} />
          </div>
        </section>

        <section className="border-t border-line pt-2">
          <div className="label flex items-center gap-1 px-1 pb-1">
            <Moon size={12} /> Luna
          </div>
          <div className="flex items-center gap-3 border border-line bg-panel px-2 py-2">
            <span className="text-[calc(44px*var(--fs))] leading-none">{moon.emoji}</span>
            <div className="min-w-0">
              <div className="text-[calc(16px*var(--fs))] font-bold text-paper">{moon.name}</div>
              <div className="text-xs text-fog tabular-nums">illuminata al {Math.round(moon.illum * 100)}%</div>
              <div className="text-[calc(10px*var(--fs))] text-fog-dim tabular-nums">{Math.floor(moon.age)} giorni dalla luna nuova</div>
            </div>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <Cell label="Luna piena" value={moon.toFull < 0.5 ? 'stanotte' : dayName(now.getTime() + moon.toFull * DAY)} />
            <Cell label="Luna nuova" value={moon.toNew < 0.5 ? 'stanotte' : dayName(now.getTime() + moon.toNew * DAY)} />
          </div>
          <div className="px-1 pt-1 text-[calc(9px*var(--fs))] leading-snug text-fog-dim">
            Con la luna piena o quasi la notte in mare è chiara; con la luna nuova è buia.
          </div>
        </section>
      </div>
    </div>
  )
}
