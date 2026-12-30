import { plural } from '../log/contract.ts'

export const truncate = (text: string, width: number) =>
  text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export function ageText(ms: number): string {
  if (ms < HOUR_MS) return plural(Math.max(0, Math.floor(ms / MINUTE_MS)), 'minute')

  return ms < 2 * DAY_MS ? plural(Math.floor(ms / HOUR_MS), 'hour') : plural(Math.floor(ms / DAY_MS), 'day')
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// `today 08:03`, or `29 Dec 08:03`.
export function dayTime(at: number, now: number): string {
  const date = new Date(at)
  const isToday = date.toDateString() === new Date(now).toDateString()
  const [hours, minutes] = [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, '0'))

  return `${isToday ? 'today' : `${date.getDate()} ${MONTHS[date.getMonth()]}`} ${hours}:${minutes}`
}
