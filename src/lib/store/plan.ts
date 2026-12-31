import { useEffect } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { today } from '@/lib/coach/dates'
import { addExtraRun, removeExtraRun } from '@/lib/coach/extra-run'
import { withIds } from '@/lib/coach/generate'
import { fixLongRuns } from '@/lib/coach/longrun'
import { fixPaces, repacePlan } from '@/lib/coach/repace'
import type { Feedback } from '@/lib/coach/feedback'
import type { Adjustment, Goal, Plan, Profile, Session, Zone } from '@/lib/coach/schema'
import type { RaceRecord } from '@/lib/coach/vdot'
import type { Volume } from '@/lib/coach/volume'
import { DEFAULT_ZONES } from '@/lib/coach/zones'

interface CorosSync {
  /** Plan ID COROS de l'exécution en cours (null tant que le plan n'est pas envoyé). */
  planId: string | null
  /** true si le plan a été créé sur COROS, même si son ID n'a pas pu être retrouvé. */
  created: boolean
  /** Premier jour du plan sur COROS (jour 0 des séances) : début du plan, ou jour de l'envoi si le plan avait déjà commencé. */
  startDate?: string
  /** Empreinte de chaque jour au moment de l'envoi. */
  synced: Record<string, string>
}

/** Activité COROS liée à une séance. labelId null = déliée volontairement (pas de liaison auto). */
export interface ActivityLink {
  labelId: string | null
  sportType: number
  auto: boolean
}

/** Bilan hebdomadaire proposé par Claude. */
export interface Review {
  createdAt: string
  adjustment: Adjustment
  status: 'pending' | 'applied' | 'dismissed'
}

interface PlanState {
  goal: Goal | null
  profile: Profile | null
  zones: Zone[]
  plan: Plan | null
  coros: CorosSync
  links: Record<string, ActivityLink>
  /** Ressenti par séance */
  feedback: Record<string, Feedback>
  /** Records des 12 derniers mois (COROS ou saisis) */
  records: RaceRecord[]
  /** Volume réel calculé depuis COROS */
  volume: Volume | null
  /** Bilans par numéro de semaine */
  reviews: Record<number, Review>
  setGoal: (goal: Goal) => void
  setProfile: (profile: Profile | null) => void
  setZones: (zones: Zone[]) => void
  /** Nouvelle allure seuil : zones remplacées et allures des séances à venir recalculées. Renvoie les dates des séances modifiées. */
  retuneZones: (zones: Zone[]) => string[]
  /** Séances à venir : allures cibles incohérentes avec leur zone ramenées à l'allure de la zone. */
  repairPaces: () => void
  /** Semaines à venir : la sortie longue redevient la plus longue sortie de la semaine. */
  repairLongRuns: () => void
  setPlan: (plan: Plan) => void
  /** Remplace les semaines à venir par celles d'un plan regénéré ; les semaines passées, liaisons et ressentis restent. */
  replaceUpcoming: (next: Plan) => void
  setCoros: (patch: Partial<CorosSync>) => void
  markSynced: (hashes: Record<string, string>) => void
  applyChanges: (changes: Adjustment['changes']) => void
  /** Ajoute une séance facile à une semaine (volume repris aux autres sorties). Faux si la semaine n'a pas la place. */
  addExtraRun: (week: number, date: string) => boolean
  removeExtraRun: (week: number) => void
  setLinks: (links: Record<string, ActivityLink>) => void
  setRecords: (records: RaceRecord[]) => void
  setFeedback: (sessionId: string, feedback: Feedback | null) => void
  setVolume: (volume: Volume | null) => void
  saveReview: (week: number, adjustment: Adjustment) => void
  setReviewStatus: (week: number, status: Review['status']) => void
  importData: (data: unknown) => void
  reset: () => void
}

/** Objectif d'avant le profil de parcours (trailKm / trailElevation) → format actuel. */
function migrateGoal(goal: unknown): Goal | null {
  if (!goal || typeof goal !== 'object') return null
  const g = goal as Record<string, unknown>
  return {
    courseKm: (g.trailKm as number | null) ?? null,
    elevationGain: (g.trailElevation as number | null) ?? null,
    terrain: g.distance === 'trail' ? 'trail' : 'road',
    course: null,
    currentWeeklyKm: null,
    ...g,
  } as Goal
}

/** Séances faites : reliées à une activité ou notées par le coureur. */
export function doneIds(s: Pick<PlanState, 'links' | 'feedback'>) {
  return new Set([...Object.entries(s.links).flatMap(([id, l]) => (l.labelId ? [id] : [])), ...Object.keys(s.feedback)])
}

/** Bilan pas encore appliqué, écrit pour une semaine qui vient de changer : à refaire. */
function withoutPending(reviews: Record<number, Review>, week: number) {
  if (reviews[week]?.status !== 'pending') return reviews
  const { [week]: _outdated, ...rest } = reviews
  return rest
}

const EMPTY_SYNC: CorosSync = { planId: null, created: false, synced: {} }

export const usePlan = create<PlanState>()(
  persist(
    (set, get) => ({
      goal: null,
      profile: null,
      zones: DEFAULT_ZONES,
      plan: null,
      coros: EMPTY_SYNC,
      links: {},
      reviews: {},
      records: [],
      volume: null,
      feedback: {},
      setGoal: (goal) => set({ goal }),
      setProfile: (profile) => set({ profile }),
      setZones: (zones) => set({ zones }),
      retuneZones: (zones) => {
        const s = get()
        const { plan, changed } = s.plan ? repacePlan(s.plan, s.zones, zones, s.goal, today()) : { plan: null, changed: [] }
        set({ zones, plan })
        return changed
      },
      repairPaces: () => {
        const s = get()
        if (!s.plan) return
        const { plan, changed } = fixPaces(s.plan, s.zones, s.goal, today())
        if (changed.length) set({ plan })
      },
      repairLongRuns: () => {
        const s = get()
        if (!s.plan) return
        const { plan, changed } = fixLongRuns(s.plan, s.zones, today(), doneIds(s))
        if (changed.length) set({ plan })
      },
      setPlan: (plan) => set({ plan, coros: EMPTY_SYNC, links: {}, reviews: {}, feedback: {} }),
      replaceUpcoming: (next) =>
        set((s) => {
          if (!s.plan || !next.weeks.length) return { plan: next }
          const cut = next.weeks[0].start
          const past = s.plan.weeks.filter((w) => w.end < cut)
          // Semaine en cours coupée au milieu : ses séances d'avant la coupure restent dans la première nouvelle semaine.
          const current = s.plan.weeks.find((w) => w.start < cut && w.end >= cut)
          const earlier = current?.sessions.filter((x) => x.date < cut) ?? []
          const weeks = [
            ...past,
            ...next.weeks.map((w, i) => ({
              ...w,
              number: past.length + i + 1,
              start: i === 0 && current ? current.start : w.start,
              sessions: i === 0 ? [...earlier, ...w.sessions] : w.sessions,
            })),
          ]
          const kept = new Set(weeks.flatMap((w) => w.sessions.map((x) => x.id)))
          const only = <T,>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([id]) => kept.has(id)))
          return {
            plan: { ...s.plan, name: next.name, overview: next.overview, raceStrategy: next.raceStrategy, raceDate: next.raceDate, generator: next.generator, weeks },
            links: only(s.links),
            feedback: only(s.feedback),
          }
        }),
      setCoros: (patch) => set((s) => ({ coros: { ...s.coros, ...patch } })),
      markSynced: (hashes) => set((s) => ({ coros: { ...s.coros, synced: { ...s.coros.synced, ...hashes } } })),
      applyChanges: (changes) =>
        set((s) => {
          if (!s.plan) return s
          const weeks = s.plan.weeks.map((w) => {
            let sessions: Session[] = w.sessions
            for (const c of changes) {
              if (c.date < w.start || c.date > w.end) continue
              if (c.action !== 'add') sessions = sessions.filter((x) => x.date !== c.date || x.type === 'strength')
              if (c.session) sessions = [...sessions, ...withIds([c.session])]
            }
            // Séance en plus remplacée ou retirée par le bilan : la semaine redevient une semaine normale.
            const { extra, ...rest } = w
            const kept = extra && sessions.some((x) => x.id === extra.id)
            return { ...rest, ...(kept ? { extra } : {}), sessions: [...sessions].sort((a, b) => a.date.localeCompare(b.date)) }
          })
          return { plan: { ...s.plan, weeks } }
        }),
      addExtraRun: (number, date) => {
        const s = get()
        const week = s.plan?.weeks.find((w) => w.number === number)
        const next = week && addExtraRun(week, s.zones, s.goal, date, today(), doneIds(s))
        if (!s.plan || !next) return false
        set({ plan: { ...s.plan, weeks: s.plan.weeks.map((w) => (w === week ? next : w)) }, reviews: withoutPending(s.reviews, number) })
        return true
      },
      removeExtraRun: (number) =>
        set((s) =>
          s.plan
            ? {
                plan: { ...s.plan, weeks: s.plan.weeks.map((w) => (w.number === number ? removeExtraRun(w, today(), doneIds(s)) : w)) },
                reviews: withoutPending(s.reviews, number),
              }
            : s,
        ),
      setLinks: (links) => set((s) => ({ links: { ...s.links, ...links } })),
      setRecords: (records) => set({ records }),
      setFeedback: (sessionId, feedback) =>
        set((s) => {
          const next = { ...s.feedback }
          if (feedback) next[sessionId] = feedback
          else delete next[sessionId]
          return { feedback: next }
        }),
      setVolume: (volume) => set({ volume }),
      saveReview: (week, adjustment) =>
        set((s) => ({ reviews: { ...s.reviews, [week]: { createdAt: new Date().toISOString(), adjustment, status: 'pending' } } })),
      setReviewStatus: (week, status) =>
        set((s) => (s.reviews[week] ? { reviews: { ...s.reviews, [week]: { ...s.reviews[week], status } } } : s)),
      importData: (data) => {
        const d = data as Partial<PlanState>
        if (!d || typeof d !== 'object' || !d.plan?.weeks) throw new Error('Invalid file: no plan found.')
        set({
          goal: migrateGoal(d.goal),
          profile: d.profile ?? null,
          zones: d.zones ?? DEFAULT_ZONES,
          plan: d.plan,
          coros: d.coros ?? EMPTY_SYNC,
          links: d.links ?? {},
          reviews: d.reviews ?? {},
          records: d.records ?? [],
          feedback: d.feedback ?? {},
          volume: d.volume ?? null,
        })
      },
      reset: () => set({ plan: null, coros: EMPTY_SYNC, links: {}, reviews: {}, feedback: {} }),
    }),
    {
      name: 'coach.plan',
      version: 1,
      // v0 : objectif sans profil de parcours (trailKm / trailElevation).
      migrate: (state, version) => {
        const s = state as Record<string, unknown>
        if (version < 1) s.goal = migrateGoal(s.goal)
        return { links: {}, reviews: {}, records: [], volume: null, feedback: {}, ...s } as unknown as PlanState
      },
    },
  ),
)

export function allSessions(plan: Plan | null) {
  return plan?.weeks.flatMap((w) => w.sessions) ?? []
}

/**
 * À monter une fois : corrige les séances à venir dès que le plan ou les zones changent (y compris à la synchro) :
 * allures cohérentes avec leur zone, sortie longue plus longue que les footings.
 */
export function usePlanRepair() {
  const plan = usePlan((s) => s.plan)
  const zones = usePlan((s) => s.zones)
  useEffect(() => {
    usePlan.getState().repairPaces()
    usePlan.getState().repairLongRuns()
  }, [plan, zones])
}
