import { useMutation, useQuery } from '@tanstack/react-query'
import { TextShimmer } from '@/components/arc/text-shimmer/text-shimmer'
import { Activity, ChevronLeft, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { Chip } from '@/components/ui/chip'
import { CourseCard } from '@/components/CourseCard'
import { Input } from '@/components/ui/input'
import { claudeErrorMessage } from '@/lib/coach/claude'
import { WEEKDAYS, WEEKDAYS_SHORT, addDays, planWeeks, today } from '@/lib/coach/dates'
import { formatClock, formatPace, parseClock } from '@/lib/coach/format'
import { clearDraft, extractProfile, generatePlan, isGenerating, loadDraft, markDraftFailed, type PlanDraft, type Progress } from '@/lib/coach/generate'
import { DISTANCES, type Goal, type GoalDistance, type Profile } from '@/lib/coach/schema'
import type { CourseProfile } from '@/lib/coach/gpx'
import { bestVdot, thresholdPace } from '@/lib/coach/vdot'
import { reachableWeekKm } from '@/lib/coach/progression'
import { computeVolume } from '@/lib/coach/volume'
import { zonesFromThreshold } from '@/lib/coach/zones'
import { normalizeActivities } from '@/lib/coros/activities'
import { useActivityHistory } from '@/lib/coros/activity-hooks'
import { profileFromRuns } from '@/lib/coach/profile-from-runs'
import { useGarminConnected } from '@/lib/garmin/client'
import { useSuuntoConnected } from '@/lib/suunto/client'
import { useHasImportedRuns } from '@/lib/strava/imported'
import { mergeRecords } from '@/lib/coach/records'
import { useCorosAuth } from '@/lib/coros/auth-store'
import { fetchProfileData, fetchRecords } from '@/lib/coros/data'
import { usePlan } from '@/lib/store/plan'
import { ROUTES } from '@/lib/coach/routes'
import { api } from '@/platform/api'

const PREDICTION_KEY: Partial<Record<GoalDistance, keyof Profile['predictions']>> = {
  '5k': 'fiveK',
  '10k': 'tenK',
  half: 'half',
  marathon: 'marathon',
}

/** Réponses de l'onboarding de la plateforme lues ici (trail, volume recommandé). */
type OnboardingAnswers = {
  target_weekly_km?: number
  target_weekly_gain?: number
  utmb_index?: number | null
  goal?: { terrain?: string; date?: string | null; race?: { km: number; elevation: number } | null }
  course?: CourseProfile | null
  terrain_access?: { access: string[]; currentGain: number }
}

const DEFAULT_GOAL: Goal = {
  distance: '10k',
  courseKm: null,
  elevationGain: null,
  terrain: 'road',
  course: null,
  currentWeeklyKm: null,
  raceDate: addDays(today(), 70),
  targetTime: null,
  level: 'intermediate',
  days: [1, 3, 5, 6],
  longRunDay: 6,
  strength: false,
}

export function OnboardingPage() {
  const navigate = useNavigate()
  const store = usePlan()
  const coros = useCorosAuth((s) => s.connected)
  const garmin = useGarminConnected()
  const suunto = useSuuntoConnected()
  const imported = useHasImportedRuns()
  const history = useActivityHistory()
  const connected = coros || garmin || suunto || imported
  // COROS : lecture complète (forme, récupération, prédictions de la montre) ; sinon, calcul à partir des sorties.
  const source = coros ? 'COROS' : garmin ? 'Garmin' : suunto ? 'Suunto' : imported ? 'Strava' : 'watch'
  const [goal, setGoal] = useState<Goal>({ ...DEFAULT_GOAL, ...store.goal })
  const [targetText, setTargetText] = useState(goal.targetTime ? formatClock(goal.targetTime) : '')
  const [progress, setProgress] = useState<Progress | null>(null)

  const update = (patch: Partial<Goal>) => setGoal((g) => ({ ...g, ...patch }))
  // Volume de pointe recommandé à l'onboarding de la plateforme (hors session plateforme : rien).
  const overview = useQuery({
    queryKey: ['account', 'overview'],
    queryFn: () => api<{ answers: OnboardingAnswers | null }>('/account/overview'),
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const answers = overview.data?.answers
  const recommendedPeak = answers?.target_weekly_km
  const recommendedGain = answers?.target_weekly_gain
  useEffect(() => {
    if (!answers) return
    const patch: Partial<Goal> = {}
    if (recommendedPeak && goal.peakWeeklyKm == null) patch.peakWeeklyKm = recommendedPeak
    // Trail préparé à l'onboarding (course, profil, terrain, index UTMB) : repris tant que le coach n'a pas d'autre parcours.
    const race = answers.goal?.race
    const trail = answers.goal?.terrain === 'trail' || (!!race && race.km > 0 && race.elevation / race.km > 15)
    if (trail && race && !goal.course && goal.distance !== 'trail') {
      Object.assign(patch, {
        distance: 'trail',
        terrain: 'trail',
        courseKm: answers.course?.distanceKm ?? race.km,
        elevationGain: answers.course?.gain ?? race.elevation,
        course: answers.course ?? null,
        ...(answers.goal?.date ? { raceDate: answers.goal.date } : {}),
      } satisfies Partial<Goal>)
    }
    if (trail) {
      if (goal.peakWeeklyGain == null && recommendedGain) patch.peakWeeklyGain = recommendedGain
      if (goal.currentWeeklyGain == null && answers.terrain_access) patch.currentWeeklyGain = answers.terrain_access.currentGain
      if (!goal.terrainAccess && answers.terrain_access) patch.terrainAccess = answers.terrain_access.access
      if (goal.utmbIndex == null && answers.utmb_index) patch.utmbIndex = answers.utmb_index
    }
    if (Object.keys(patch).length) update(patch)
  }, [answers]) // eslint-disable-line react-hooks/exhaustive-deps
  const weeks = planWeeks(goal.raceDate)
  const reachable = reachableWeekKm(goal)
  const prediction = PREDICTION_KEY[goal.distance] && store.profile?.predictions[PREDICTION_KEY[goal.distance]!]

  const readCoros = useMutation({
    mutationFn: async () => {
      if (!coros) {
        const { data } = await history.refetch()
        if (!data?.length) throw new Error(`No runs found on ${source} yet.`)
        return profileFromRuns(data)
      }
      const [raw, records] = await Promise.all([fetchProfileData(), fetchRecords().catch(() => [])])
      const volume = computeVolume(normalizeActivities(raw.querySportRecords))
      const profile = await extractProfile(raw)
      return { profile: { ...profile, weeklyKm: volume.avg4w || profile.weeklyKm }, volume, records }
    },
    onSuccess: ({ profile, volume, records }) => {
      store.setProfile(profile)
      store.setVolume(volume)
      if (records.length > 0) store.setRecords(mergeRecords(store.records, records))
      const threshold = profile.thresholdPace ?? (records.length ? thresholdPace(bestVdot(records)!) : null)
      if (threshold) store.setZones(zonesFromThreshold(threshold))
      if (volume.avg4w > 0) update({ currentWeeklyKm: Math.round(Math.max(volume.avg4w, volume.lastMonthWeekly)) })
    },
  })

  const generate = useMutation({
    mutationFn: async (resume: PlanDraft | null) => {
      const final = resume?.goal ?? { ...goal, targetTime: targetText.trim() ? parseClock(targetText) : null }
      // Même objectif qu'une génération qui a échoué : on garde les étapes déjà réussies.
      const previous = loadDraft()
      if (!resume && previous && JSON.stringify(previous.goal) === JSON.stringify(final)) resume = previous
      store.setGoal(final)
      return generatePlan(final, store.profile, store.zones, setProgress, store.records, resume)
    },
    onSuccess: (plan) => {
      clearDraft()
      store.setPlan(plan)
      navigate(ROUTES.plan)
    },
    onError: () => markDraftFailed(),
    onSettled: () => setProgress(null),
  })

  // Une génération interrompue par un rechargement reprend là où elle s'était arrêtée.
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current) return
    resumed.current = true
    const draft = loadDraft()
    if (draft && !draft.failed && !isGenerating()) generate.mutate(draft)
  }, [generate])

  const toggleDay = (d: number) => {
    const days = goal.days.includes(d) ? goal.days.filter((x) => x !== d) : [...goal.days, d].sort()
    update({ days, longRunDay: days.includes(goal.longRunDay) ? goal.longRunDay : (days[days.length - 1] ?? 6) })
  }

  const targetOk = targetText.trim() === '' || parseClock(targetText) !== null
  // Tout ce qui bloque la génération est dit sous le bouton (un bouton grisé sans raison ressemble à une panne).
  const blockers = [
    !goal.currentWeeklyKm && 'enter your current weekly volume',
    goal.days.length < 2 && 'pick at least 2 running days',
    weeks.error && 'choose a race date at least 4 weeks away',
    !targetOk && 'write the target time like 1:45:00 or 1h45',
  ].filter((b): b is string => !!b)
  const canGenerate = blockers.length === 0

  if (generate.isPending && progress) {
    return (
      <div className="flex min-h-[70dvh] flex-col justify-center px-2">
        <Sparkles className="size-10 text-accent" />
        <h1 className="mt-4 text-3xl font-medium tracking-tight">Building your plan</h1>
        <TextShimmer as="p" className="mt-2 text-lg font-medium">{`${progress.step}…`}</TextShimmer>
        <div className="mt-6 h-2 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-700"
            style={{ width: `${Math.max(8, (progress.done / progress.total) * 100)}%` }}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="grid gap-4 pb-6 lg:grid-cols-2">
      <header className="flex items-center gap-2 pt-4 lg:col-span-2">
        <Link to={ROUTES.today} aria-label="Back" className="-ml-2 p-2">
          <ChevronLeft className="size-6" />
        </Link>
        <h1 className="font-heading text-2xl font-medium tracking-tight">My goal</h1>
      </header>

      <div className="flex flex-col gap-4 lg:[&>*:last-child]:flex-1">
      <Card>
        <div className="flex items-center gap-3">
          <Activity className="size-6 text-accent" />
          <div className="flex-1">
            <CardTitle>My {source} data</CardTitle>
          </div>
        </div>
        {store.profile && (
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <Stat label="Threshold pace" value={store.profile.thresholdPace ? `${formatPace(store.profile.thresholdPace)} /km` : '—'} />
            <Stat label="VO2max" value={store.profile.vo2max ? String(store.profile.vo2max) : '—'} />
            <Stat label="4-week volume" value={store.volume ? `${store.volume.avg4w} km/wk` : '—'} />
            <Stat label="Longest run" value={store.profile.longestRunKm != null ? `${store.profile.longestRunKm} km` : '—'} />
            <p className="col-span-2 text-muted-foreground">{store.profile.notes}</p>
          </dl>
        )}
        <Button
          variant="secondary"
          className="mt-4 w-full"
          disabled={!connected || readCoros.isPending}
          onClick={() => readCoros.mutate()}
        >
          {readCoros.isPending ? <TextShimmer>Reading your data…</TextShimmer> : store.profile ? 'Re-read my data' : `Read my ${source} data`}
        </Button>
        {!connected && <p className="mt-2 text-xs text-muted-foreground">Connect COROS, Garmin or Suunto in Settings.</p>}
        {readCoros.error && <p className="mt-2 text-sm text-destructive">{claudeErrorMessage(readCoros.error)}</p>}
      </Card>
        <CourseCard goal={goal} update={update} />
      </div>

      <Card className="space-y-5">
        <Field label="Distance">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(DISTANCES) as GoalDistance[]).map((d) => (
              <Chip key={d} active={goal.distance === d} onClick={() => update({ distance: d })}>
                {DISTANCES[d]}
              </Chip>
            ))}
          </div>
        </Field>

        <Field label="Current volume (km per week)">
          <Input
            inputMode="numeric"
            placeholder="e.g. 32"
            value={goal.currentWeeklyKm ?? ''}
            onChange={(e) => update({ currentWeeklyKm: Number(e.target.value.replace(',', '.')) || null })}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            {store.volume
              ? `${source}: ${store.volume.avg4w} km/wk over 4 weeks · last month ${store.volume.lastMonthKm} km (${store.volume.lastMonthWeekly} km/wk) · this month ${store.volume.thisMonthKm} km.`
              : `Your plan starts from this volume. “Read my ${source} data” calculates it for you.`}
          </p>
        </Field>

        <Field label="Biggest week (km)">
          <Input
            inputMode="numeric"
            placeholder="Coach decides"
            value={goal.peakWeeklyKm ?? ''}
            onChange={(e) => update({ peakWeeklyKm: Number(e.target.value.replace(',', '.')) || null })}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            {goal.peakWeeklyKm && goal.currentWeeklyKm
              ? `Your plan: from ${goal.currentWeeklyKm} km a week now to ${Math.min(goal.peakWeeklyKm, reachable ?? Infinity)} km in the biggest week (a few weeks before the race), about ${Math.round((goal.currentWeeklyKm + Math.min(goal.peakWeeklyKm, reachable ?? Infinity)) / 2)} km a week on average.`
              : 'The most km you’ll run in a single week, a few weeks before the race. Leave empty to let the coach decide.'}
            {recommendedPeak && goal.peakWeeklyKm !== recommendedPeak ? ` Recommended: ${recommendedPeak} km.` : ''}
          </p>
        </Field>

        {(goal.distance === 'trail' || goal.terrain === 'trail') && (
          <Field label="Peak climbing (m D+ per week)">
            <Input
              inputMode="numeric"
              placeholder="Coach decides"
              value={goal.peakWeeklyGain ?? ''}
              onChange={(e) => update({ peakWeeklyGain: Number(e.target.value) || null })}
            />
            <p className="mt-1.5 text-sm text-muted-foreground">
              {recommendedGain ? `Recommended for your race: ${recommendedGain.toLocaleString('en-GB')} m a week at the peak.` : 'In trail, climbing matters as much as distance.'}
              {goal.utmbIndex ? ` UTMB index ${goal.utmbIndex}.` : ''}
            </p>
          </Field>
        )}

        <Field label="Race date">
          <Input type="date" min={addDays(today(), 28)} value={goal.raceDate} onChange={(e) => update({ raceDate: e.target.value })} />
          <p className={weeks.error ? 'mt-1.5 text-sm text-destructive' : 'mt-1.5 text-sm text-muted-foreground'}>
            {weeks.error ?? `${weeks.weeks.length}-week plan starting ${weeks.start}.`}
          </p>
        </Field>

        <Field label="Target time (h:mm:ss, optional)">
          <Input aria-invalid={!targetOk} placeholder={prediction ? formatClock(prediction) : '0:50:00 or 50min'} value={targetText} onChange={(e) => setTargetText(e.target.value)} />
          {prediction && (
            <button type="button" className="mt-1.5 text-sm font-medium text-accent" onClick={() => setTargetText(formatClock(prediction))}>
              {coros ? 'COROS' : 'Predicted'}: {formatClock(prediction)} — use it
            </button>
          )}
        </Field>

        <Field label="Level">
          <div className="grid grid-cols-3 gap-2">
            {(['beginner', 'intermediate', 'advanced'] as const).map((l) => (
              <Chip key={l} active={goal.level === l} onClick={() => update({ level: l })} className="px-2">
                {{ beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' }[l]}
              </Chip>
            ))}
          </div>
        </Field>

        <Field label={`Available days (${goal.days.length})`}>
          <div className="grid grid-cols-7 gap-1.5">
            {WEEKDAYS_SHORT.map((d, i) => (
              <Chip key={i} active={goal.days.includes(i)} onClick={() => toggleDay(i)} className="px-0" aria-label={WEEKDAYS[i]}>
                {d}
              </Chip>
            ))}
          </div>
        </Field>

        <Field label="Long run on">
          <div className="flex flex-wrap gap-2">
            {goal.days.map((d) => (
              <Chip key={d} active={goal.longRunDay === d} onClick={() => update({ longRunDay: d })}>
                {WEEKDAYS[d]}
              </Chip>
            ))}
          </div>
        </Field>

        <Field label="Longest weekday run (km, optional)">
          <Input
            inputMode="numeric"
            placeholder="No limit"
            value={goal.maxWeekdayKm ?? ''}
            onChange={(e) => update({ maxWeekdayKm: Number(e.target.value.replace(',', '.')) || null })}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">Monday to Friday, warm-up included. Your long run is not limited: it takes the extra volume.</p>
          {reachable !== null && Math.max(goal.peakWeeklyKm ?? 0, goal.currentWeeklyKm ?? 0) > reachable && (
            <p role="status" className="mt-1.5 text-sm text-amber-500">
              With this limit and {goal.days.length} running days, your biggest week can’t go over {reachable} km. Add a day or raise the limit to run more.
            </p>
          )}
        </Field>

        <label className="flex items-center justify-between gap-4">
          <span className="font-medium">Strength session</span>
          <input type="checkbox" className="size-6 accent-[var(--accent)]" checked={goal.strength} onChange={(e) => update({ strength: e.target.checked })} />
        </label>
      </Card>

      {generate.error && <Card className="text-sm text-destructive whitespace-pre-line lg:col-span-2">{claudeErrorMessage(generate.error)}</Card>}
      {blockers.length > 0 && (
        <p role="status" className="text-center text-sm text-muted-foreground lg:col-span-2">
          To generate your plan: {blockers.join(' · ')}.
        </p>
      )}

      <Button className="w-full lg:col-span-2" disabled={!canGenerate || generate.isPending} onClick={() => generate.mutate(null)}>
        <Sparkles className="size-5" />
        {store.plan ? 'Regenerate my plan' : 'Generate my plan'}
      </Button>
      {store.plan && <p className="text-center text-xs text-muted-foreground lg:col-span-2">Your current plan will be replaced.</p>}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-muted p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-medium tabular-nums">{value}</dd>
    </div>
  )
}
