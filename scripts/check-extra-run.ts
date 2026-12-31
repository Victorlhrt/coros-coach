// Tests hors ligne : séance en plus dans la semaine et limite de distance en semaine.
import './node-env'
import { addDays, mondayOf } from '../src/lib/coach/dates'
import { addExtraRun, canRemoveExtraRun, extraRunDays, removeExtraRun, suggestExtraDay } from '../src/lib/coach/extra-run'
import { sessionTotals, weekMeters } from '../src/lib/coach/metrics'
import { planVolumes } from '../src/lib/coach/progression'
import type { Goal, Session, Week } from '../src/lib/coach/schema'
import { checkWeekdayCap, checkWeekdayRoom, roomOutsideLongRun } from '../src/lib/coach/weekday-cap'
import { zonesFromThreshold } from '../src/lib/coach/zones'

const fails: string[] = []
const expect = (cond: boolean, label: string) => (cond ? console.log('✓', label) : fails.push(label))
const zones = zonesFromThreshold(244)
const mon = mondayOf('2027-01-06')
const d = (n: number) => addDays(mon, n)
const step = (km: number, zone = 2) => ({ kind: 'work' as const, target: 'distance' as const, value: km * 1000, zone, paceFast: null, paceSlow: null })
const run = (id: string, day: number, km: number, type: Session['type'] = 'easy'): Session => ({
  id, date: d(day), type, title: `${km} km run`, description: `Run ${km} km easy.`, blocks: [step(km, type === 'tempo' ? 4 : 2)], strengthMinutes: null, elevationGain: null,
})
const week = (sessions: Session[], patch: Partial<Week> = {}): Week => ({ number: 1, start: d(0), end: d(6), phase: 'build', focus: '', targetKm: 0, longRunKm: 0, sessions, ...patch })
const km = (s: Session) => sessionTotals(s, zones).meters / 1000
const total = (w: Week) => weekMeters(w.sessions, zones) / 1000
const none = new Set<string>()
const goal = { days: [1, 3, 6], longRunDay: 6, maxWeekdayKm: 11, distance: 'marathon', terrain: 'road', courseKm: null } as unknown as Goal

// Mardi qualité, jeudi footing, dimanche sortie longue.
const base = week([run('tue', 1, 10, 'tempo'), run('thu', 3, 11), run('sun', 6, 19, 'long')])
{
  const days = extraRunDays(base, d(0))
  expect(days.length === 4 && !days.includes(d(3)), 'jours libres : ceux sans séance')
  expect(extraRunDays(base, d(4)).join() === [d(4), d(5)].join(), 'jours passés non proposés')
  expect(suggestExtraDay(base, days) !== d(5), 'veille de sortie longue évitée')
  const next = addExtraRun(base, zones, goal, d(4), d(0), none)!
  const by = (id: string) => next.sessions.find((s) => s.id === id)!
  const extra = by(next.extra!.id)
  expect(next.sessions.length === 4 && extra.type === 'easy' && extra.date === d(4), 'séance facile ajoutée au jour choisi')
  expect(km(extra) >= 5 && km(extra) <= 8, `taille raisonnable (${km(extra)} km)`)
  expect(km(by('tue')) === 10, 'qualité inchangée')
  expect(km(by('thu')) < 11 && km(by('thu')) >= 4.9, `footing raccourci (${km(by('thu'))} km)`)
  expect(km(by('sun')) >= 19 * 0.89, `sortie longue presque entière (${km(by('sun'))} km)`)
  expect(total(next) <= total(base) * 1.11, `volume : ${total(base)} → ${total(next)} km`)
  expect(base.sessions[1].blocks[0].kind === 'work' && km(base.sessions[1]) === 11, 'semaine d’origine non modifiée')
  expect(extraRunDays(next, d(0)).length === 0, 'une seule séance en plus par semaine')
  expect(JSON.stringify(removeExtraRun(next, d(0), none)) === JSON.stringify(base), 'retrait : semaine d’origine rendue')
  const doneExtra = new Set([next.extra!.id])
  expect(!canRemoveExtraRun(next, doneExtra) && removeExtraRun(next, d(5), doneExtra) === next, 'séance en plus faite : non retirable')
  const back = removeExtraRun(next, d(4), new Set(['thu']))
  expect(km(back.sessions.find((s) => s.id === 'thu')!) < 11 && km(back.sessions.find((s) => s.id === 'sun')!) === 19, 'retrait : séance déjà courue gardée telle quelle')
}
{
  const next = addExtraRun(base, zones, goal, d(4), d(4), new Set(['tue', 'thu']))!
  expect(km(next.sessions.find((s) => s.id === 'thu')!) === 11, 'séance déjà faite jamais raccourcie')
  expect(addExtraRun(base, zones, goal, d(3), d(0), none) === null, 'jour occupé refusé')
  expect(extraRunDays(week([run('r', 6, 42, 'race')]), d(0)).length === 0, 'pas de séance en plus la semaine de course')
  expect(addExtraRun(week([run('a', 1, 4), run('b', 6, 6, 'long')]), zones, goal, d(3), d(0), none) === null, 'semaine trop légère refusée')
}
// Limite en semaine.
expect(roomOutsideLongRun(goal) === 22 && roomOutsideLongRun({ ...goal, days: [1, 3, 5, 6] }) === null && roomOutsideLongRun({ ...goal, maxWeekdayKm: null }) === null, 'place hors sortie longue')
expect(checkWeekdayCap([run('x', 1, 15, 'tempo'), run('y', 3, 11), run('z', 6, 28, 'long')], goal, zones, 'S1').length === 1, 'séance de semaine à 15 km refusée, sortie longue libre')
expect(checkWeekdayRoom([{ number: 1, phase: 'build', focus: '', targetKm: 50, longRunKm: 18, targetGain: 0 }], goal).length === 1, 'structure impossible avec la limite refusée')
{
  const v = planVolumes(14, { ...goal, currentWeeklyKm: 30, peakWeeklyKm: 52 })
  const build = v.filter((w) => w.kind !== 'race')
  console.log(v.map((w) => `${w.targetKm}/${w.longRunKm}`).join(' '))
  expect(build.every((w) => w.targetKm - w.longRunKm <= 22.5), 'progression : le reste de la semaine tient dans la limite')
  expect(Math.max(...build.map((w) => w.longRunKm)) >= 28, 'progression marathon : sortie longue d’au moins 28 km')
  const free = planVolumes(14, { ...goal, maxWeekdayKm: null, currentWeeklyKm: 30, peakWeeklyKm: 52 })
  expect(free.every((w) => w.kind === 'race' || w.longRunKm <= w.targetKm * 0.36), 'sans limite : progression inchangée (35 %)')
}

if (fails.length) {
  console.error('\n✗ ' + fails.join('\n✗ '))
  process.exit(1)
}
