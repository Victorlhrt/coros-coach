// Tests hors ligne : séance en plus dans la semaine et limite de distance en semaine.
import './node-env'
import { addDays, mondayOf } from '../src/lib/coach/dates'
import { addExtraRun, canRemoveExtraRun, extraRunDays, removeExtraRun, suggestExtraDay } from '../src/lib/coach/extra-run'
import { sessionTotals, weekMeters } from '../src/lib/coach/metrics'
import { planVolumes, reachableWeekKm } from '../src/lib/coach/progression'
import { trimToCap } from '../src/lib/coach/generate'
import { repacePlan } from '../src/lib/coach/repace'
import { usePlan } from '../src/lib/store/plan'
import type { Goal, Plan, Session, Week } from '../src/lib/coach/schema'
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
  expect(km(extra) >= 4 && km(extra) <= 8, `taille raisonnable (${km(extra)} km)`)
  expect(km(by('tue')) === 10, 'qualité inchangée')
  expect(km(by('thu')) < 11 && km(by('thu')) >= 4.9, `footing raccourci (${km(by('thu'))} km)`)
  expect(km(by('sun')) >= 19 * 0.89, `sortie longue presque entière (${km(by('sun'))} km)`)
  expect(Math.abs(total(next) - total(base)) < 0.06, `même volume : ${total(base)} → ${total(next)} km`)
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
// Même volume sur une séance de plus, semaine après semaine.
for (const [q, e, l] of [[10, 11, 12], [11, 11, 16], [11, 8, 10], [11, 11, 22], [11, 11, 29], [11, 11, 32]]) {
  const w = week([run('tue', 1, q, 'tempo'), run('thu', 3, e), run('sun', 6, l, 'long')])
  const n = addExtraRun(w, zones, goal, d(4), d(0), none)
  const list = n?.sessions.map((s) => Math.round(km(s) * 10) / 10) ?? []
  expect(!!n && list.length === 4 && Math.abs(total(n) - total(w)) < 0.06 && list[3] >= l * 0.89, `${q}/${e}/${l} = ${total(w)} km → ${list.join('/')} = ${n ? total(n).toFixed(1) : '?'} km`)
}
{
  const w = week([run('mon', 0, 11), run('tue', 1, 10, 'tempo'), run('thu', 3, 9), run('sun', 6, 20, 'long')])
  const n = addExtraRun(w, zones, goal, d(4), d(0), none)!
  expect(Math.abs(total(n) - total(w)) < 0.06 && km(n.sessions.find((s) => s.id === 'sun')!) === 20, `deux footings : partagés sans toucher la sortie longue (${n.sessions.map(km).join('/')})`)
}
{
  const w = week([run('tue', 1, 10), run('thu', 3, 12), run('sun', 6, 14, 'long')])
  const strides = { ...run('thu', 3, 12), blocks: [step(5.3), { kind: 'repeat' as const, repeats: 6, steps: [step(0.1, 5), step(1)] }] }
  const v = week([run('tue', 1, 9), strides, run('sun', 6, 14, 'long')])
  const n = addExtraRun(v, zones, goal, d(4), d(0), none)!
  expect(Math.abs(total(n) - total(v)) < 0.06, `footing avec accélérations : même volume (${total(v).toFixed(1)} → ${total(n).toFixed(1)}, ${n.sessions.map((s) => km(s).toFixed(1)).join('/')})`)
  expect(addExtraRun(w, zones, goal, d(4), d(4), new Set(['tue', 'thu'])) === null, 'il ne reste qu’une sortie longue courte : rien à partager')
}
// Limite en semaine.
expect(roomOutsideLongRun(goal) === 22 && roomOutsideLongRun({ ...goal, days: [1, 3, 5, 6] }) === 34 && roomOutsideLongRun(goal, [3, 6]) === 11 && roomOutsideLongRun({ ...goal, maxWeekdayKm: null }) === null, 'place hors sortie longue')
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

// Volume accessible annoncé dans le formulaire.
expect(reachableWeekKm(goal) === 54 && reachableWeekKm({ ...goal, distance: '10k', maxWeekdayKm: 8 }) === 32 && reachableWeekKm({ ...goal, maxWeekdayKm: null }) === null, 'plus grosse semaine possible')
// Dernière tentative : 2 km + 4 × 2,5 km + 2 km → sous 11 km, titre à jour.
{
  const s: Session = { ...run('i', 1, 14, 'interval'), title: '4 × 2.5 km', description: 'Run 4 x 2.5 km.', blocks: [step(2), { kind: 'repeat', repeats: 4, steps: [step(2.5, 4)] }, step(2)] }
  trimToCap(s, 11, zones)
  expect(km(s) <= 11.3 && s.title.startsWith('3 ×') && s.description.includes('3 x'), `fractionné ramené sous la limite (${km(s)} km, ${s.title})`)
}
const planOf = (w: Week): Plan => ({ id: 'p', createdAt: '', name: '', overview: '', startDate: d(0), raceDate: d(80), weeks: [w] })
// Allure seuil changée entre l'ajout et le retrait : les séances rendues ont les nouvelles allures.
{
  const paced = week([run('tue', 1, 10, 'tempo'), run('thu', 3, 11), { ...run('sun', 6, 19, 'long'), blocks: [step(13), { ...step(6, 3), paceFast: 262, paceSlow: 278 }] }])
  const added = addExtraRun(paced, zones, goal, d(4), d(0), none)!
  const after = zonesFromThreshold(237)
  const direct = repacePlan(planOf(paced), zones, after, null, d(0)).plan.weeks[0]
  const viaExtra = removeExtraRun(repacePlan(planOf(added), zones, after, null, d(0)).plan.weeks[0], d(0), none)
  expect(JSON.stringify(viaExtra.sessions) === JSON.stringify(direct.sessions), 'retrait après changement de seuil : allures à jour')
}
// Store : bilan hebdomadaire et séance en plus (dates réelles, semaine prochaine).
{
  const next = addDays(mondayOf(addDays(mondayOf(new Date().toISOString().slice(0, 10)), 8)), 0)
  const at = (n: number) => addDays(next, n)
  const w: Week = { ...base, start: at(0), end: at(6), sessions: base.sessions.map((s, i) => ({ ...s, date: at([1, 3, 6][i]) })) }
  const review = { summary: '', newThresholdPace: null, changes: [] }
  const init = () => {
    usePlan.setState({ plan: planOf(w), zones, goal, links: {}, feedback: {}, reviews: {} })
    usePlan.getState().saveReview(1, review)
    return usePlan.getState().addExtraRun(1, at(4))
  }
  const now = () => usePlan.getState().plan!.weeks[0]
  expect(init() && now().sessions.length === 4 && !usePlan.getState().reviews[1], 'store : séance ajoutée, bilan en attente écarté')
  usePlan.getState().applyChanges([{ date: at(4), action: 'remove', reason: '', session: null }])
  expect(now().sessions.length === 3 && !now().extra, 'séance en plus retirée par le bilan : la semaine redevient normale')
  init()
  usePlan.getState().applyChanges([{ date: at(1), action: 'remove', reason: '', session: null }])
  expect(!!now().extra, 'autre séance modifiée par le bilan : séance en plus gardée')
  init()
  usePlan.getState().removeExtraRun(1)
  expect(JSON.stringify(now()) === JSON.stringify(w), 'store : retrait, semaine d’origine')
}

if (fails.length) {
  console.error('\n✗ ' + fails.join('\n✗ '))
  process.exit(1)
}
