/*
 * Limite di Open-Meteo gratuito: 5000 "chiamate" l'ora per indirizzo internet,
 * e una richiesta con 49 punti ne vale 49. Superato il limite risponde 429 per
 * il resto dell'ora: insistere a ogni spostamento della carta non serve, si
 * aspetta qualche minuto e intanto si mostra l'ultima previsione salvata.
 */

const PAUSE_MS = 10 * 60 * 1000
let blockedUntil = 0

export const meteoBlocked = () => Date.now() < blockedUntil

/** Da chiamare con lo stato HTTP di ogni risposta di Open-Meteo. */
export function noteMeteoStatus(status) {
  if (status === 429) blockedUntil = Date.now() + PAUSE_MS
}
