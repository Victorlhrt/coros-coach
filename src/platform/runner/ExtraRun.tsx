import { ArrowRight, Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Dialog, DialogContent } from '@/components/arc/dialog/dialog'
import { Button } from '@/components/shadcn/button'
import { formatDay, today } from '@/lib/coach/dates'
import { addExtraRun, canRemoveExtraRun, extraRunDays, suggestExtraDay } from '@/lib/coach/extra-run'
import { formatDistance } from '@/lib/coach/format'
import { sessionTotals, weekMeters } from '@/lib/coach/metrics'
import type { Week } from '@/lib/coach/schema'
import { pushDays } from '@/lib/coros/sync'
import { doneIds, usePlan } from '@/lib/store/plan'
import { useSettings } from '@/lib/store/settings'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/**
 * Met la montre à jour après un ajout ou un retrait : la séance en plus, et les jours modifiés déjà envoyés.
 * Un jour redevenu vide part en repos. Rien à faire si le plan n'est pas sur COROS.
 */
async function updateWatch(extraDate: string, changed: string[], added: boolean) {
  const { plan, coros } = usePlan.getState()
  const dates = [...(added || coros.synced[extraDate] !== undefined ? [extraDate] : []), ...changed.filter((d) => coros.synced[d] !== undefined)].filter((d) => d >= today())
  if (!plan || !coros.created || !dates.length) return toast.success(added ? 'Extra run added' : 'Extra run removed, your other runs are back to normal')
  try {
    if (await pushDays(plan, dates, added ? 'your extra run' : 'your week without the extra run')) toast.success('Week updated, on your watch too')
    else toast.success(added ? 'Extra run added in the app only' : 'Removed in the app only: it is still on your watch')
  } catch (err) {
    toast.error(err)
  }
}

/**
 * « Add a run » : une séance facile en plus, décidée au dernier moment pour une semaine donnée. On montre ce qui
 * change avant de valider ; une fois ajoutée, le même bouton la retire et rend leur volume aux autres sorties.
 */
export function ExtraRunButton({ week }: { week: Week }) {
  const { links, feedback, removeExtraRun } = usePlan()
  const [open, setOpen] = useState(false)
  const [now] = useState(today)
  const done = useMemo(() => doneIds({ links, feedback }), [links, feedback])

  if (week.extra) {
    if (week.end < now || !canRemoveExtraRun(week, done)) return null
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          const extra = week.extra!
          const date = week.sessions.find((s) => s.id === extra.id)?.date
          removeExtraRun(week.number)
          if (date) void updateWatch(date, extra.originals.map((s) => s.date), false)
        }}
      >
        <X /> Remove extra run
      </Button>
    )
  }
  if (extraRunDays(week, now).length === 0) return null
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Plus /> Add a run
      </Button>
      {open && <ExtraRunDialog week={week} now={now} done={done} onClose={() => setOpen(false)} />}
    </>
  )
}

function ExtraRunDialog({ week, now, done, onClose }: { week: Week; now: string; done: Set<string>; onClose: () => void }) {
  const { zones, goal, addExtraRun: add } = usePlan()
  const units = useSettings((s) => s.units)
  const days = extraRunDays(week, now)
  const [date, setDate] = useState(() => suggestExtraDay(week, days) ?? days[0])
  const next = useMemo(() => addExtraRun(week, zones, goal, date, now, done), [week, zones, goal, date, now, done])
  const before = new Map(week.sessions.map((s) => [s.id, sessionTotals(s, zones).meters]))

  const confirm = () => {
    const changed = next?.extra?.originals.map((s) => s.date) ?? []
    const ok = add(week.number, date)
    onClose()
    if (ok) void updateWatch(date, changed, true)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add a run this week" description="Same weekly distance, spread over one more easy run. Your other runs get shorter, quality sessions don’t change.">
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Day of the extra run">
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={d === date}
                onClick={() => setDate(d)}
                className={cn('h-9 rounded-full border px-3.5 text-sm transition-colors', d === date ? 'border-foreground/50 bg-foreground/10' : 'text-muted-foreground hover:text-foreground')}
              >
                {d === now ? 'Today' : formatDay(d, { weekday: 'short', day: 'numeric' })}
              </button>
            ))}
          </div>

          {next ? (
            <div className="rounded-2xl border">
              <ul className="divide-y">
                {next.sessions.map((s) => {
                  const meters = sessionTotals(s, zones).meters
                  const was = before.get(s.id)
                  const changed = was === undefined || Math.abs(was - meters) >= 100
                  return (
                    <li key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                      <span className="w-14 shrink-0 text-muted-foreground">{formatDay(s.date, { weekday: 'short', day: 'numeric' })}</span>
                      <span className="min-w-0 flex-1 truncate">{s.title}</span>
                      <span className={cn('flex shrink-0 items-center gap-1.5 tabular-nums', !changed && 'text-muted-foreground')}>
                        {was !== undefined && changed && (
                          <>
                            <span className="text-muted-foreground">{formatDistance(was, units)}</span>
                            <ArrowRight className="size-3 text-muted-foreground" />
                          </>
                        )}
                        {meters > 0 ? formatDistance(meters, units) : '—'}
                      </span>
                    </li>
                  )
                })}
              </ul>
              <p className="flex justify-between border-t px-4 py-3 text-sm">
                <span className="text-muted-foreground">Week total</span>
                <span className="tabular-nums">
                  {formatDistance(weekMeters(week.sessions, zones), units)} → {formatDistance(weekMeters(next.sessions, zones), units)}
                </span>
              </p>
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">The runs you have left this week are too short to share with one more run.</p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!next} onClick={confirm}>
              <Plus /> Add this run
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
