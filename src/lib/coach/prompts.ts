import { reachableWeekKm } from './progression'
import { DISTANCES_FR as DISTANCES, TERRAINS_FR as TERRAINS, type Goal, type Profile, type Zone } from './schema'
import { WEEKDAYS_FR as WEEKDAYS, formatDayFr as formatDay } from './dates'
import { formatClock, formatPace } from './format'
import { courseShape, describeShape } from './course-shape'
import { RECORD_DISTANCES, bestVdot, predictTime, thresholdPace, type RaceRecord } from './vdot'

export const COACH_SYSTEM = `Tu es un coach de course à pied expérimenté (méthodes type Daniels, Pfitzinger, Canova adaptées au niveau).
Langue : ces consignes sont en français, mais tout ce que lit le coureur est rédigé en anglais (nom du plan, titres et descriptions des séances, focus des semaines, stratégie de course, bilans, raisons des ajustements), en tutoyant (« you »), avec un ton direct et bienveillant. Allures en min/km, distances en km.

Principes :
- Périodisation : base (endurance, volume) → spécifique (allure de course, seuil, VMA) → affûtage (volume réduit de 30 à 50 %, intensité conservée).
- 80 % du volume en endurance facile (zones 1-2). Une à deux séances de qualité par semaine maximum, jamais deux jours durs d'affilée.
- Hausse de volume ≤ 10 % par semaine (ou jusqu'à +5 km depuis un petit volume, pour atteindre le volume de pointe visé), une semaine allégée (-20 à -30 %) toutes les 3 à 4 semaines, sauf règle contraire donnée pour la durée du plan (un plan court n'en a pas).
- Sortie longue : elle progresse jusqu'à la longueur que demande l'objectif, atteinte 3 à 5 semaines avant la course : 10 km → 14-16 km, semi → 18-21 km, marathon → 30-34 km (plafond en durée : 3 h). Elle représente 30 à 40 % du volume hebdo ; si le volume est trop faible pour l'atteindre, fais monter le volume (≤ 10 % par semaine) plutôt que de raccourcir la sortie longue. Hausse de la sortie longue : 1 à 2 km par semaine, en recul les semaines allégées. Dès la première semaine, c'est la plus longue sortie de la semaine : aucune autre séance ne la dépasse.
- Sorties longues spécifiques : en phase spécifique (build, peak), environ une sortie longue sur deux intègre des blocs à l'allure de course objectif (bloc "repeat" ou blocs work avec paceFast/paceSlow), par exemple 3 × 3 km allure semi avec 1 km facile entre, les 5 à 8 derniers km à allure marathon, ou une progressive qui finit à allure course. Elle compte alors comme une des séances de qualité de la semaine. En base, sortie longue facile, éventuellement avec quelques accélérations ; en affûtage, plus courte avec un bloc d'allure bref.
- Semaine de course : chaque sortie avant la course garde une activation, jamais un footing purement facile. Par exemple 3 à 4 jours avant : 30-40 min facile avec 3 × 1 km à allure course ; 1 à 2 jours avant : 20-25 min facile avec 4 à 6 lignes droites de 20 s (blocs work courts en zone 5, récupération en marchant ou trottinant).
- Chaque séance de qualité commence par un échauffement (10-20 min zone 1-2) et finit par un retour au calme (5-15 min).
- Respecte strictement les jours disponibles donnés et le jour de sortie longue.

Format des blocs :
- target "time" en secondes ou "distance" en mètres, entiers.
- zone 1 à 6 : 1 récupération, 2 endurance, 3 tempo / allure marathon, 4 seuil, 5 VMA, 6 sprint.
- paceFast / paceSlow (secondes/km) pour les blocs de qualité (zones 3 à 6), tirés du tableau des zones ou de l'allure objectif, et toujours cohérents avec la zone de l'étape (un effort en zone 5 se court à l'allure Z5 du tableau, jamais à l'allure d'endurance) ; null pour l'endurance, la récupération, l'échauffement et le retour au calme (pilotage à la fréquence cardiaque).
- Un fractionné = un bloc "repeat" (repeats 1 à 20) contenant uniquement des étapes work et recovery.
- Pas de séance de repos : un jour sans séance est un jour de repos.
- Volume : l'app additionne les distances ; un bloc en durée est converti avec l'allure médiane de sa zone (tableau des zones). Donne l'endurance et la sortie longue en distance pour que le volume soit exact, et respecte le volume hebdomadaire visé à ±10 %.
- Renforcement (type strength) : blocks vide, strengthMinutes renseigné, exercices dans la description.

Spécificité du parcours :
- Si le parcours a du dénivelé, prépare-le : côtes courtes (VMA) et longues (seuil) en phase spécifique, sorties longues vallonnées, travail de descente (excentrique) avant une course descendante, renforcement des quadriceps.
- Pour une séance en côte, l'allure n'a pas de sens : pilote à la zone FC (paceFast/paceSlow null) avec des cibles en durée, et précise dans la description « on a 6-8% hill » par exemple.
- En trail, raisonne en temps plutôt qu'en distance pour les sorties longues.`

export function describeZones(zones: Zone[]) {
  return zones.map((z) => `Z${z.zone} ${z.name} : ${formatPace(z.paceFast)}–${formatPace(z.paceSlow)} /km`).join('\n')
}

export function describeCourse(goal: Goal) {
  const c = goal.course
  if (!c) {
    if (!goal.elevationGain) return `Parcours : ${TERRAINS[goal.terrain].toLowerCase()}, profil non fourni.`
    return `Parcours : ${TERRAINS[goal.terrain].toLowerCase()}, ${goal.elevationGain} m D+.`
  }
  const segments = [...c.segments]
    .sort((a, b) => b.elevation - a.elevation)
    .slice(0, 10)
    .sort((a, b) => a.startKm - b.startKm)
    .map((s) => `- ${s.kind === 'climb' ? 'montée' : 'descente'} km ${s.startKm} → ${s.endKm} : ${s.elevation} m, ${s.grade} %`)
  return [
    `Parcours (GPX « ${c.name} ») : ${c.distanceKm} km, ${c.gain} m D+, ${c.loss} m D-, altitude ${c.minEle}–${c.maxEle} m, terrain ${TERRAINS[goal.terrain].toLowerCase()}.`,
    segments.length > 0 ? `Segments marquants :\n${segments.join('\n')}` : 'Parcours roulant, sans montée marquée.',
    describeShape(courseShape(c)),
  ].join('\n')
}

/** Plan trail : objectif trail, ou parcours à plus de 15 m D+ par km. */
export function isTrailGoal(goal: Goal) {
  const km = goal.courseKm ?? goal.course?.distanceKm ?? 0
  const gain = goal.course?.gain ?? goal.elevationGain ?? 0
  return goal.distance === 'trail' || goal.terrain === 'trail' || (km > 0 && gain / km > 15)
}

const ACCESS_FR: Record<string, string> = {
  mountain: 'montagne à moins d’une heure',
  hills: 'collines proches (montées de 50 m et plus)',
  stairs: 'escaliers ou rues raides',
  treadmill: 'tapis de course inclinable',
  flat: 'environnement plat',
}

/** Règles et données propres au trail : le plan travaille autant le dénivelé que le volume. */
export function describeTrail(goal: Goal) {
  if (!isTrailGoal(goal)) return ''
  const access = goal.terrainAccess ?? []
  const outdoors = access.includes('mountain') || access.includes('hills')
  return [
    'PLAN TRAIL : le dénivelé compte autant que le volume.',
    '- Chaque semaine a un D+ visé (targetGain) qui progresse comme le volume : +10 % par semaine au plus, recul les semaines allégées, -40 à -60 % en affûtage. Chaque séance indique son D+ (elevationGain, 0 sur le plat) et la somme des séances d’une semaine respecte targetGain à ±20 %.',
    '- Sorties longues en durée (target "time"), sur terrain vallonné, avec le D+ concentré là où la course le demande ; marche active en côte raide (> 15 %) comme en course, avec bâtons si la course les autorise.',
    '- Séances spécifiques : côtes courtes en zone 5 (30 s à 2 min), côtes longues au seuil (5 à 15 min), montées continues en endurance, descentes techniques et excentriques (la descente use les quadriceps), renforcement (squats, fentes, step-ups, gainage) une fois par semaine.',
    '- Pour les ultras (> 60 km), week-ends chargés (sortie longue le samedi + sortie moyenne le dimanche) en phase spécifique, et répétition du ravitaillement et du matériel.',
    `- Profil de la course : adapte le plan à sa forme. D+ concentré au début → montées longues dès l’échauffement et départ prudent ; au milieu → enchaînement montée/descente sur fatigue ; à la fin → montées et descentes en fin de sortie longue, quand les jambes sont fatiguées. Longue descente finale → excentrique et descentes en fin de séance.`,
    access.length
      ? `- Terrain disponible : ${access.map((a) => ACCESS_FR[a] ?? a).join(', ')}. ${outdoors ? 'Utilise ce relief pour les séances de côtes et les sorties longues.' : 'Pas de relief proche : le D+ vient des escaliers, du tapis incliné (10-15 %) et de séances de côtes sur les pentes disponibles ; propose une sortie en relief le week-end toutes les 2 à 3 semaines (à indiquer dans la description).'} Écris dans la description où faire la séance (« on the treadmill at 12% », « on your local hill », « stadium stairs »).`
      : '',
    goal.currentWeeklyGain != null ? `D+ actuel : environ ${goal.currentWeeklyGain} m par semaine. La semaine 1 en part.` : '',
    goal.peakWeeklyGain ? `D+ de pointe visé : ${goal.peakWeeklyGain} m par semaine, atteint avant l’affûtage.` : '',
    goal.utmbIndex
      ? `Index UTMB : ${goal.utmbIndex} (repères : 300-450 débutant à intermédiaire, 450-600 bon coureur, 600-750 très bon, > 750 élite). Il donne le niveau réel en trail : calibre l’intensité des côtes et l’objectif de temps avec lui.`
      : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export function describeGoal(goal: Goal) {
  const peak = goal.peakWeeklyKm ? Math.min(goal.peakWeeklyKm, reachableWeekKm(goal) ?? Infinity) : null
  const distance = goal.courseKm ?? goal.course?.distanceKm
  const lines = [
    `Objectif : ${DISTANCES[goal.distance]}${distance && (goal.distance === 'trail' || goal.course) ? ` (${distance} km)` : ''}`,
    `Date de course : ${goal.raceDate} (${formatDay(goal.raceDate)})`,
    `Temps visé : ${goal.targetTime ? formatClock(goal.targetTime) : 'non précisé (finir en forme)'}`,
    `Niveau : ${{ beginner: 'débutant', intermediate: 'intermédiaire', advanced: 'confirmé' }[goal.level]}`,
    `Jours disponibles : ${goal.days.map((d) => WEEKDAYS[d]).join(', ')}`,
    `Jour de sortie longue : ${WEEKDAYS[goal.longRunDay]}`,
    `Renforcement : ${goal.strength ? 'oui, 1 séance de 20-30 min par semaine sur un jour disponible' : 'non'}`,
    goal.maxWeekdayKm
      ? `Limite en semaine : du lundi au vendredi, aucune sortie de plus de ${goal.maxWeekdayKm} km, échauffement et retour au calme compris (la sortie longue et la course ne sont pas concernées). Le volume supplémentaire va sur la sortie longue.`
      : '',
    goal.currentWeeklyKm
      ? `Volume actuel : ${goal.currentWeeklyKm} km/semaine. C’est le point de départ : la semaine 1 doit être proche de ce volume (jamais une baisse brutale), puis progresser.`
      : 'Volume actuel : inconnu, pars prudemment.',
    peak
      ? `Volume de pointe visé : ${peak} km/semaine (recommandé au coureur et accepté). Atteins ce volume pour la semaine la plus chargée avant l’affûtage : c’est un objectif, pas un plafond lointain. Monte de +10 % par semaine, ou jusqu’à +5 km depuis un petit volume.`
      : '',
    describeCourse(goal),
    describeTrail(goal),
  ]
  return lines.filter(Boolean).join('\n')
}

export function describeRecords(records: RaceRecord[]) {
  if (records.length === 0) return ''
  const v = bestVdot(records)!
  const lines = records.map((r) => {
    const d = RECORD_DISTANCES.find((x) => x.key === r.key)!
    return `- ${d.label} : ${formatClock(r.seconds)}${r.date ? ` (${r.date})` : ''}`
  })
  const preds = RECORD_DISTANCES.map((d) => `${d.label} ${formatClock(predictTime(v, d.meters))}`).join(', ')
  return `Records des 12 derniers mois :\n${lines.join('\n')}\nVDOT ${v} → allure seuil ${formatPace(thresholdPace(v))} /km ; équivalences : ${preds}.`
}

export function describeProfile(profile: Profile | null, records: RaceRecord[] = []) {
  const rec = describeRecords(records)
  if (!profile) return rec || 'Données COROS : indisponibles (pars d’un niveau prudent).'
  const p = profile.predictions
  const pred = [
    p.fiveK && `5 km ${formatClock(p.fiveK)}`,
    p.tenK && `10 km ${formatClock(p.tenK)}`,
    p.half && `semi ${formatClock(p.half)}`,
    p.marathon && `marathon ${formatClock(p.marathon)}`,
  ].filter(Boolean)
  return [
    'Données COROS :',
    profile.thresholdPace && `- allure seuil : ${formatPace(profile.thresholdPace)} /km`,
    profile.lthr && `- FC seuil : ${profile.lthr} bpm`,
    profile.vo2max && `- VO2max : ${profile.vo2max}`,
    pred.length > 0 && `- prédictions : ${pred.join(', ')}`,
    profile.weeklyKm != null && `- volume moyen récent : ${profile.weeklyKm} km/semaine`,
    profile.longestRunKm != null && `- plus longue sortie récente : ${profile.longestRunKm} km`,
    profile.runsPerWeek != null && `- sorties par semaine : ${profile.runsPerWeek}`,
    `- ${profile.notes}`,
    rec,
  ]
    .filter(Boolean)
    .join('\n')
}
