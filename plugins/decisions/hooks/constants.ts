export const PANE = 'decisions'
// A closed decision or act stays for this long after its last change.
export const CLOSED_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const REPLY_COLOR = 'cyan'
export const MARKS = {
  open: '◆',
  ruled: '✓',
  withdrawn: '✗',
  reply: '↳',
  later: '…',
  none: '·',
  look: '◎',
  yours: '☐',
  yoursDone: '☑',
} as const
export const LIVE_COLOR = '#ff6b6b'
export const TITLE_COLOR = '#ffffff'
