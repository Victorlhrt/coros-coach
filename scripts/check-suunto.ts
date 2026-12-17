// Vérifie hors ligne la lecture des réponses de l'API Suunto (GET /v3/workouts, jeton JWT) et la fusion avec une autre
// montre. Échantillon construit sur la spécification OpenAPI d'apizone.suunto.com (startTime en ms UTC,
// timeOffsetInMinutes, totalDistance en m, totalTime en s, hrdata.workoutAvgHR, SummaryExtension.avgCadence en Hz).
import { mergeActivities } from '../src/lib/garmin/merge'
import { normalizeSuuntoWorkouts, suuntoUsername } from '../server/src/platform/suunto-normalize'

const errors: string[] = []
const expect = (ok: boolean, msg: string) => ok || errors.push(msg)

const payload = [
  {
    workoutKey: '5bd6eaff52ce7b074fc4fa28',
    activityId: 1,
    startTime: Date.UTC(2026, 11, 14, 23, 30), // 23 h 30 UTC = 00 h 30 le 15 à Paris (+60)
    timeOffsetInMinutes: 60,
    totalTime: 3000,
    totalDistance: 10000,
    hrdata: { workoutAvgHR: 148, workoutMaxHR: 171 },
    extensions: [{ type: 'SummaryExtension', avgCadence: 1.45 }],
    workoutName: 'Night run',
  },
  { workoutKey: '5bd6ea2552ce7b074fc4f931', activityId: 22, startTime: Date.UTC(2026, 11, 10, 8), timeOffsetInMinutes: 60, totalTime: 7200, totalDistance: 18000 },
  { workoutKey: '5bd6eaaf52ce7b074fc4f9ed', activityId: 53, startTime: Date.UTC(2026, 11, 9, 18), totalTime: 1800, totalDistance: 6000 },
  { workoutKey: '5bd6ea9252ce7b074fc4f9be', activityId: 2, startTime: Date.UTC(2026, 11, 8, 18), totalTime: 3600, totalDistance: 30000 }, // vélo
  { workoutKey: '5bd6eb1952ce7b074fc4fa56', activityId: 60, startTime: Date.UTC(2026, 11, 7, 9), totalTime: 3600, totalDistance: 8000 }, // orientation
]

const runs = normalizeSuuntoWorkouts({ error: null, payload })
expect(runs.length === 3, `3 sorties de course attendues, ${runs.length} lues`)
const night = runs[0]
expect(night?.labelId === 'suunto:5bd6eaff52ce7b074fc4fa28', `identifiant ${night?.labelId}`)
expect(night?.date === '2026-12-15', `jour local ${night?.date} (attendu 2026-12-15)`)
expect(night?.paceSecPerKm === 300, `allure ${night?.paceSecPerKm}`)
expect(night?.avgHr === 148, `FC ${night?.avgHr}`)
expect(night?.avgCadence === 174, `cadence ${night?.avgCadence} (1.45 Hz → 174 pas/min)`)
expect(runs[1]?.sportType === 102, `trail ${runs[1]?.sportType}`)
expect(runs[2]?.sportType === 101, `tapis ${runs[2]?.sportType}`)
expect(normalizeSuuntoWorkouts(null).length === 0, 'réponse vide')

// Même sortie sur COROS et Suunto : gardée une fois.
const coros = [{ ...night, labelId: '123', startMs: night.startMs! + 60_000, meters: 10_050 }]
expect(mergeActivities(coros, runs).length === 3, 'doublon COROS / Suunto retiré')

const jwt = `x.${Buffer.from(JSON.stringify({ user: 'runner42', exp: 1 })).toString('base64url')}.y`
expect(suuntoUsername(jwt) === 'runner42', 'revendication user du JWT')
expect(suuntoUsername('pas-un-jwt') === null, 'jeton illisible')

if (errors.length) {
  console.error(`check-suunto : ${errors.length} erreur(s)\n- ${errors.join('\n- ')}`)
  process.exit(1)
}
console.log('check-suunto : OK')
