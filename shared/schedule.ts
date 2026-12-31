// When a scheduled task runs. Used by the server to start tasks and by the page to show the next times.
import type { Repeat, Task } from './types.ts'

export type Plan = Pick<Task, 'repeat' | 'time' | 'endDate' | 'days' | 'date'> & { createdAt?: number }
export const REPEATS: Record<Repeat, string> = {
  manual: 'Only when I run it', once: 'Once', hourly: 'Every hour', daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', custom: 'On chosen days',
}
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** The next times a task falls on, on this computer's clock. */
export function nextRuns(plan: Plan, count: number, from = new Date()): Date[] {
  if (plan.repeat === 'manual') return []
  const [hours = 0, minutes = 0] = plan.time.split(':').map(Number)
  const end = plan.endDate ? new Date(`${plan.endDate}T23:59:59`) : null
  if (plan.repeat === 'once') {
    const at = new Date(`${plan.date}T${plan.time}`)
    return at > from ? [at] : []
  }
  const weekday = new Date(plan.createdAt ?? from).getDay()
  const fits = (day: number) => (plan.repeat === 'weekdays' ? day % 6 !== 0 : plan.repeat === 'weekly' ? day === weekday : plan.repeat === 'custom' ? plan.days.includes(day) : true)
  const at = new Date(from)
  if (plan.repeat === 'hourly') at.setMinutes(minutes, 0, 0)
  else at.setHours(hours, minutes, 0, 0)
  const runs: Date[] = []
  for (let tries = 0; runs.length < count && tries < 60; tries++) {
    if (at > from && fits(at.getDay())) {
      if (end && at > end) break
      runs.push(new Date(at))
    }
    if (plan.repeat === 'hourly') at.setHours(at.getHours() + 1)
    else at.setDate(at.getDate() + 1)
  }
  return runs
}
const clock = (time: string) => new Date(`2000-01-01T${time}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
/** The plan in words, such as "Every weekday at 8:00 AM". */
const days = new Intl.ListFormat('en-US')
export function timing(plan: Plan): string {
  const name = REPEATS[plan.repeat]
  if (plan.repeat === 'manual') return name
  if (plan.repeat === 'hourly') return `${name} at ${plan.time.slice(3)} minutes past`
  if (plan.repeat === 'once') return `Once, on ${new Date(`${plan.date}T00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${clock(plan.time)}`
  if (plan.repeat === 'custom') return `Every ${days.format(plan.days.toSorted((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => DAY_NAMES[day]!))} at ${clock(plan.time)}`
  return `${name}${plan.repeat === 'weekly' ? ` on ${DAY_NAMES[new Date(plan.createdAt ?? Date.now()).getDay()]}` : ''} at ${clock(plan.time)}`
}
