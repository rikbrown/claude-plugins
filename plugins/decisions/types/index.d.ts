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

// One worktree's decisions. `next` is the number of the next ID; it restarts at 1 when no decision is left. `epic` is
// the directory of the log that the last call named.
export type Ledger = { next: number; decisions: Decision[]; epic: string | null; pending: PendingEntry[] }

// One answer that Claude gave with the `reply` tool.
export type Reply = {
  // Markdown.
  text: string
  // The tool_use_id of the call: the row a jump reveals. An answer to two messages has one, stored with both.
  mention: string
  at: number
  // False until the person jumps to it, or starts a turn while it is at the bottom of the transcript.
  isRead: boolean
}

// A prompt of the person that reached the model in this session.
export type Message = {
  // `M1`, `M2`, …: the `to` of the reply tool, and the argument of `/decisions M3`.
  id: string
  at: number
  text: string
  // Whether it holds only option names such as `D3a`. It then takes no reply.
  isRuling: boolean
  // `open` until the turn that it reached ends. `later` while its answer waits on work.
  state: 'open' | 'later' | 'closed'
  // What the answer waits on. Null in each other state.
  waitsOn: string | null
  // The tool_use_ids of the calls that gave it `later`, oldest first.
  laterCalls: string[]
  // The row a jump reveals while it has no reply: its own, then the last text of its turn.
  row: string | null
  replies: Reply[]
}

// `next` is the number of the next ID. `starters`: the messages that started the turn that runs now.
export type Messages = { next: number; starters: string[]; items: Message[] }

declare module 'claude-code' {
  interface PluginState {
    decisions: {
      ledger: Ledger
      messages: Shaped<Messages>
      // The prompts of the person that did not reach the model yet, by message ID. One that they take back never does.
      waiting: Record<string, string>
      // By `messageKey` of the message id: true for a main-thread text block that a tool call followed in the same
      // turn. Drawn dim.
      isNarration: StateFamily<boolean>
      // The decision or message that the pane shows in full.
      expanded: string | null
      // Whether the pane lists ruled and withdrawn decisions; false at the start of each session.
      showClosed: boolean
    }
  }
}
