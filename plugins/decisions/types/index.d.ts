// A stop clause, by its letter in `log/contract.ts`, or the direction check.
export type Stop = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'direction'
export type Kind =
  | 'gate'
  | 'product-ux'
  | 'scope'
  | 'process'
  | 'architecture'
  | 'other'
  | 'eval'
  | 'merge'
  | 'database'
  | 'naming'
export type Alarm = 'waiver' | 'drift' | 'eval'

// `session`: the name of the worktree.
export type Common = { at: number; session: string }

export type LogLine = Common & {
  type: 'line'
  kind: Kind
  did: string
  why: string
  other: string
  undo: string
  ref: string
  // Whether a person sees the change on a screen.
  visible: boolean
  // A path on the machine of the writer. The command copies the picture to the log.
  screenshot?: string
  noScreenshot?: string
  alarm?: Alarm
  // The person would want to see this choice before the next digest. An alarm line is a look line without it.
  look?: true
}

export type StopEvent = Common & {
  type: 'stop'
  // The `uid` of the decision.
  uid: string
  event: 'raised' | 'updated' | 'ruled' | 'withdrawn'
  decision: string
  raisedAt: number
  stop: Stop
  because: string
  page: string | null
  title: string
  recommendation: string | null
  ruling: string | null
  // What waits on the ruling. Null when the card does not say it.
  holds: string | null
  // The pull requests and the tickets that the card names.
  refs: string[]
}

// What the person said about a line of a digest.
export type LineRuling = Common & { type: 'ruling'; line: string; ruling: string }

export type LogRecord = LogLine | StopEvent | LineRuling

export type DecisionStatus = 'open' | 'ruled' | 'withdrawn'

// `key` is a letter; the pane and the transcript name the option `D3a`.
export type DecisionOption = { key: string; label: string }

export type Decision = {
  id: string
  title: string
  // Markdown: the context, the options' consequences, the reason for the recommendation.
  body: string
  options: DecisionOption[]
  recommendation: string | null
  status: DecisionStatus
  // The ruling, or the reason for a withdrawal.
  ruling: string | null
  // The tool_use_ids of the main-thread calls that raised and changed it, oldest first: the rows a jump reveals.
  mentions: string[]
  raisedAt: number
  changedAt: number
  // The clause that makes it a stop, and why it applies. Null for a decision that an earlier version raised.
  stop: Stop | null
  because: string | null
  // The page of a direction check.
  page: string | null
  // The epic whose log holds its raise and its ruling.
  epic: string | null
  // Random: its identity in the log, where many worktrees have a D1. Null for a decision that an earlier version raised.
  uid: string | null
}

// A record that the log of its epic does not hold yet. `key` names the tool call and the record's place in it. `isKept`:
// the answer of its call said that the record is kept. Until then only that call writes it.
export type PendingEntry = { key: string; epic: string; record: LogRecord; isKept: boolean }

// Why no agent can do an act.
export type ActReason = 'command' | 'sign-in' | 'message' | 'payment' | 'access'

// One thing that only the person can do.
export type Act = {
  // `Y1`, `Y2`, …
  id: string
  title: string
  // The exact command, the place of the sign-in, the message, the payment or the system: `hooks/acts.ts` checks its form.
  step: string
  // What waits on it, or `nothing`.
  holds: string
  only: ActReason
  // The tool calls whose rows name it. Empty for none.
  mentions: string[]
  at: number
  // Null while it is open.
  closed: { at: number; outcome: ActOutcome } | null
}
export type ActOutcome = 'did' | 'dropped'

// The acts of one worktree, in a store key of their own: a version before 0.6.0 deletes and rewrites the ledger.
// `next` is the number of the next ID. It never restarts, so an ID that a transcript names stays that act.
export type Acts = { next: number; items: Act[] }

// One worktree's decisions. `next` is the number of the next ID; it restarts at 1 when no decision is left. `epic` is
// the directory of the log that the last call named.
export type Ledger = { next: number; decisions: Decision[]; epic: string | null; pending: PendingEntry[] }

// A look line of the epic, from any session. `id`: its number in the log, such as `L14`.
export type Look = Pick<LogLine, 'at' | 'session' | 'did' | 'why' | 'other' | 'undo' | 'ref' | 'alarm'> & { id: string }

// The unread look lines of `epic`, newest first, and those that the person read in this session. `hidden`: how many more
// unread ones the log has. `checkedAt`: when the last read of the log started.
export type LookList = { epic: string | null; checkedAt: number; hidden: number; lines: (Look & { isRead: boolean })[] }

// One answer that Claude gave the person with the `reply` tool, in this session.
export type Reply = {
  // `R1`, `R2`, …: the band's and the pane's label, and the argument of `/decisions R3`.
  id: string
  // The question or request that it answers: Claude's summary, or the first line of the person's prompt.
  question: string | null
  // Markdown.
  text: string
  // The tool_use_id of the call, or the uuid of the stored row whose text ended a turn: the row a jump reveals.
  mention: string
  at: number
  // False until the person jumps to it, or sends a prompt while it ends the transcript.
  isRead: boolean
}

// The reply that the last text of a turn makes, as its message draws it.
export type AutoReplyMark = { id: string; question: string | null }

// `next` is the number of the next ID. The list keeps the newest replies only.
export type Replies = { next: number; items: Reply[] }

declare module 'claude-code' {
  interface PluginState {
    decisions: {
      ledger: Ledger
      acts: Acts
      replies: Replies
      looks: LookList
      // By `messageKey` of the message id: true for a main-thread text block that a tool call followed in the same
      // turn. Drawn dim.
      isNarration: StateFamily<boolean>
      // By `messageKey` of the message id: the reply that the last text of a turn that the person's prompt started
      // makes.
      autoReply: StateFamily<AutoReplyMark | null>
      // The decision, look line, act or reply that the pane shows in full.
      expanded: string | null
      // Whether the pane lists ruled and withdrawn decisions; false at the start of each session.
      showClosed: boolean
    }
  }
}
