import type { Look, LookList } from '../types'

export const EMPTY_LOOKS: LookList = { epic: null, checkedAt: 0, hidden: 0, lines: [] }

const isUnread = ({ isRead }: { isRead: boolean }) => !isRead
export const unreadCount = ({ hidden, lines }: LookList) => hidden + lines.filter(isUnread).length

// The person read each line that the log gave, and it has more.
export const isDrained = (list: LookList) => list.hidden > 0 && !list.lines.some(isUnread)

export const lookFacts = ({ why, other, undo, ref }: Look, epic: string | null) =>
  [['Why', why], ['Not taken', other], ['Undo', undo], ['Reference', ref], ['Epic', epic]] as const

export const lookText = (look: Look, epic: string | null) =>
  [`${look.id}: ${look.did}`, ...lookFacts(look, epic).map(([name, value]) => `${name}: ${value}`)].join('\n')

export const markLookRead = (list: LookList, id: string): LookList => ({
  ...list,
  lines: list.lines.map(line => (line.id === id ? { ...line, isRead: true } : line)),
})

// The unread lines that the log gave, and those that the person read in this session. A line that they read while the
// log was read stays read.
export function mergeLooks(list: LookList, found: { count: number; lines: Look[] }): LookList {
  const read = list.lines.filter(line => line.isRead)
  const isRead = ({ id }: Look) => read.some(line => line.id === id)
  const fresh = found.lines.filter(line => !isRead(line)).map(line => ({ ...line, isRead: false }))

  return {
    ...list,
    hidden: Math.max(0, found.count - found.lines.length),
    lines: [...fresh, ...read].sort((left, right) => Number(right.id.slice(1)) - Number(left.id.slice(1))),
  }
}
