import { ALARMS, CLAUSE_TEST, DIRECTION, KINDS, ROUTING, STOP_KEYS } from '../log/contract.ts'
import { ACTIONS } from './ledger'

export const REPLY_DESCRIPTION = `Gives the person the answer to a question or a request of theirs. The transcript shows it in a highlighted \
box, and the band above the prompt counts it until the person reads it. An answer in prose is not marked, so the person \
can miss it: call this tool for each answer, also when the answer is the last thing of the turn, and also when it comes \
late, in a turn that a notification started.

Each message of the person has an ID, such as M7, that you see beside it.
- text: the answer only, in markdown. Do not repeat it in prose. Other news of the turn goes in prose.
- to: the message that you answer, or a list when one answer covers several. Leave it out to answer the message that \
started this turn.
- later: in place of text, when the answer waits on work or on evidence: one line that names what it waits on, \
never a choice or an approval of the person. It is not shown as an answer. Then reply to the same message, with to, when the answer is ready.

Not for an acknowledgement of a ruling, a command or an instruction, a progress note, or a merged change: write prose, \
or nothing.

${ROUTING}

Only the session that the person talks to uses this tool. A subagent puts its answer in its report.`

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'The answer, in markdown. Not with later.' },
    to: {
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
      description: 'The message that you answer, such as "M7", or several, such as ["M7", "M8"]. Default: the message that started this turn.',
    },
    later: { type: 'string', description: 'In place of text: one line that names the work or the evidence that the answer waits on.' },
  },
}

export const DESCRIPTION = `Act by default. Take your recommended option and log the choice. Do not ask first, here or in prose. \
Raise a decision only for a stop, which waits for the person's ruling.

${CLAUSE_TEST}

When two options are close, take the bolder rollout, the fix in this change, the general mechanism, fewer mechanisms, \
the prototype as the UI reference, less text, fewer alarms.

- log: record each choice that you made and that had a second option worth a sentence. Each session and subagent logs \
its own. It makes no card and no ring: the person reads it in the next digest. If a person sees the change on a \
screen, set visible and give a screenshot. Give epic only if your brief names it, or if the tool asks for it: the tool \
keeps the epic of the worktree. Do not guess it.
- raise: one item for each stop, with title, body, options, recommendation, stop (the clause), because and holds, and \
live for a fault that users outside the staff meet in production. The tool gives the IDs (D1, D2, ...) and returns \
them. Use only these IDs. The result can name an open stop of another session about the same work: one question gets \
one card. Name an option by ID and key, such as D3a. Only the session that the person talks to raises. A subagent or \
an orchestration worker sends a stop to its coordinator, with the clause, its recommendation, the work that waits on \
it and whether the fault is live. Continue the work that a stop does not block.
- raise with stop "${DIRECTION}": the one direction check of an epic, before most of its work is built. Give page: the \
URL of a page with pictures.
- update: change a decision when you refine it. Give the id and the changed fields. With another epic, the decision \
moves to it.
- rule: record the person's ruling when they give it. For an answer to a digest line, give id L14 and their words. Then \
do the work and log it.
- withdraw: close a decision that no longer applies. Give the reason in ruling.
- list: return the open decisions of this worktree in full, the 5 latest closed ones in one line each, and the messages \
of the person that have no reply. Use it after a compaction, and before you name an open ID that you did not raise in this context. Give ids to read given \
decisions, or lines of the digest, in full. Give before, and optionally limit, to page through older closed decisions.

The digest is a shell command, for the coordinator of an epic, or for a session with no coordinator when its work ends: \
decisions-log digest --epic E --publish 'COMMAND'. COMMAND publishes the directory "$1" to the one page of the epic. A \
digest does not ring.

The transcript shows each raised decision in full at the call. Do not repeat the body in your reply: name the IDs.`

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...ACTIONS] },
    epic: {
      type: 'string',
      description:
        'Each action, also list with a digest line: the directory of the epic in the log, such as "shop/previews". Take it from your brief. The ' +
        'tool keeps it for the worktree, from earlier sessions too: with no brief, leave it out until the tool asks.',
    },
    ids: {
      type: 'array',
      items: { type: 'string' },
      description: 'list: what to return in full, such as ["D12", "L14"]. Not with before or limit.',
    },
    before: { type: 'string', description: 'list: return only the closed decisions below this ID, such as D38.' },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description: 'list: the number of closed decisions. 5 by default, 20 with before.',
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Such as D3. Required for update, rule and withdraw. rule also takes a digest line, such as L14.' },
          title: { type: 'string', description: 'One line. Required for raise.' },
          body: {
            type: 'string',
            description: "Markdown: the context, each option's consequences, the reason for the recommendation. Required for raise.",
          },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string', description: 'a, b, c, ...' },
                label: { type: 'string', description: 'A short phrase.' },
              },
              required: ['key', 'label'],
            },
          },
          recommendation: { type: 'string', description: 'An option key, or a short text.' },
          ruling: { type: 'string', description: "rule: the person's ruling. withdraw: the reason." },
          stop: { type: 'string', enum: [...STOP_KEYS], description: 'The stop clause. Required for raise.' },
          because: { type: 'string', description: 'One sentence: why the clause applies. Required for raise.' },
          holds: {
            type: 'string',
            description: 'One line: the pull requests and the work that wait on the ruling, or the one word "nothing". Required for raise.',
          },
          live: { type: 'boolean', description: 'true for a fault that is live in production for users outside the staff.' },
          page: { type: 'string', description: 'The URL of a page with pictures. Required for a direction check.' },
          did: { type: 'string', description: 'log: what you did, in one sentence.' },
          why: { type: 'string', description: 'log: the reason, in one clause.' },
          other: { type: 'string', description: 'log: the option that you did not take.' },
          undo: { type: 'string', description: 'log: how to undo it, such as a command or the pull request to revert.' },
          ref: { type: 'string', description: 'log: the pull request, the commit or the file.' },
          kind: { type: 'string', enum: [...KINDS], description: 'log: gate is a release or feature gate.' },
          visible: { type: 'boolean', description: 'log: does a person see the change on a screen?' },
          screenshot: { type: 'string', description: 'log, visible: the absolute path of a PNG or JPEG.' },
          noScreenshot: { type: 'string', description: 'log, visible: why there is no screenshot.' },
          alarm: {
            type: 'string',
            enum: [...ALARMS],
            description:
              'log: shows the line in red. waiver: you used an owner waiver. drift: the work left the plan. eval: an eval blocks.',
          },
        },
      },
    },
  },
  required: ['action'],
}
