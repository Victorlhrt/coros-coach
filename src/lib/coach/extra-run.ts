import { addDays, diffDays } from './dates'
import { scaleSession } from './generate'
import { sessionTotals } from './metrics'
import type { Goal, Session, Week, Zone } from './schema'
import { weekdayCap } from './weekday-cap'

/**
 * Séance en plus, décidée au dernier moment : le coureur a un créneau de plus cette semaine. Un footing facile
 * s'ajoute et reprend du volume aux footings à venir, puis un peu à la sortie longue ; la qualité ne bouge pas.
 * Ce qui ne peut pas être repris s'ajoute à la semaine, dans la limite de 10 %.
 */

const MIN_KM = 4
const MAX_KM = 8
/** Un footing raccourci garde au moins cette distance. */
const EASY_FLOOR = 5
const LONG_CUT = 0.1
const MAX_WEEK_RISE = 0.1

const km = (s: Session, zones: Zone[]) => sessionTotals(s, zones).meters / 1000
const floorHalf = (n: number) => Math.floor(n * 2 + 1e-6) / 2

/** Jours libres d'une semaine, à partir d'aujourd'hui. Aucun la semaine de course ou si une séance en plus existe déjà. */
export function extraRunDays(week: Week, now: string) {
  if (week.extra || week.sessions.some((s) => s.type === 'race')) return []
  const days: string[] = []
  for (let d = week.start < now ? now : week.start; d <= week.end; d = addDays(d, 1)) {
    if (!week.sessions.some((s) => s.date === d)) days.push(d)
  }
  return days
}

/** Jour proposé : le plus éloigné des autres séances, de préférence pas la veille de la sortie longue. */
export function suggestExtraDay(week: Week, days: string[]) {
  const long = week.sessions.find((s) => s.type === 'long')
  const score = (d: string) => Math.min(7, ...week.sessions.map((s) => Math.abs(diffDays(d, s.date)))) - (long && addDays(d, 1) === long.date ? 0.5 : 0)
  return days.reduce<string | null>((best, d) => (best === null || score(d) > score(best) ? d : best), null)
}

/** Semaine avec la séance en plus à la date choisie, ou null si elle n'a pas la place d'en accueillir une. */
export function addExtraRun(week: Week, zones: Zone[], goal: Goal | null, date: string, now: string, done: Set<string>): Week | null {
  if (!extraRunDays(week, now).includes(date)) return null
  const total = week.sessions.reduce((a, s) => a + km(s, zones), 0)
  const open = (s: Session) => s.date >= now && !done.has(s.id)
  const long = week.sessions.find((s) => s.type === 'long' && open(s))
  const easy = week.sessions.filter((s) => (s.type === 'easy' || s.type === 'recovery') && open(s))

  const easyRoom = easy.map((s) => Math.max(0, km(s, zones) - EASY_FLOOR))
  const easyFree = easyRoom.reduce((a, r) => a + r, 0)
  // La sortie longue reste la plus longue de la semaine.
  const others = Math.max(0, ...week.sessions.filter((s) => s !== long).map((s) => km(s, zones)))
  const longFree = long ? Math.max(0, Math.min(km(long, zones) * LONG_CUT, km(long, zones) - others)) : 0

  const wanted = Math.min(MAX_KM, Math.max(EASY_FLOOR, total * 0.17), weekdayCap(goal, date) ?? Infinity)
  const size = floorHalf(Math.min(wanted, easyFree + longFree + total * MAX_WEEK_RISE))
  if (size < MIN_KM) return null

  const fromEasy = Math.min(size, easyFree)
  const fromLong = Math.min(size - fromEasy, longFree)
  const originals: Session[] = []
  const sessions = week.sessions.map((s) => {
    const i = easy.indexOf(s)
    const cut = s === long ? fromLong : i >= 0 && easyFree > 0 ? (fromEasy * easyRoom[i]) / easyFree : 0
    if (cut < 0.3) return s
    const next = structuredClone(s)
    scaleSession(next, -cut, zones)
    originals.push(s)
    return next
  })
  const extra: Session = {
    id: crypto.randomUUID(),
    date,
    type: 'easy',
    title: `Extra easy run ${size} km`,
    description: 'A bonus run because you had the time this week. Keep it fully relaxed: you should be able to talk the whole way.',
    blocks: [{ kind: 'work', target: 'distance', value: size * 1000, zone: 2, paceFast: null, paceSlow: null }],
    strengthMinutes: null,
    elevationGain: week.targetGain ? 0 : null,
  }
  return { ...week, sessions: [...sessions, extra].sort((a, b) => a.date.localeCompare(b.date)), extra: { id: extra.id, originals } }
}

/** La séance en plus peut être retirée tant qu'elle n'est pas faite. */
export const canRemoveExtraRun = (week: Week, done: Set<string>) => !!week.extra && !done.has(week.extra.id)

/** Retire la séance en plus et rend leur volume aux séances raccourcies encore à venir. */
export function removeExtraRun(week: Week, now: string, done: Set<string>): Week {
  if (!week.extra || !canRemoveExtraRun(week, done)) return week
  const { extra, ...rest } = week
  const original = new Map(extra.originals.map((s) => [s.id, s]))
  return {
    ...rest,
    sessions: week.sessions.filter((s) => s.id !== extra.id).map((s) => (s.date >= now && !done.has(s.id) ? (original.get(s.id) ?? s) : s)),
  }
}
