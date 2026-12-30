import { ALARMS, CLAUSE_TEST, DIRECTION, KINDS, ROUTING, STOP_KEYS } from '../log/contract.ts'
import { ACT_OUTCOMES, ACT_REASONS, STEP_FORMS } from './acts'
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

${ROUTING}

When two options are close, take the bolder rollout, the fix in this change, the general mechanism, fewer mechanisms, \
the prototype as the UI reference, less text, fewer alarms.

- log: record each choice that you made and that had a second option worth a sentence. Each session and subagent logs \
its own. It makes no card and no ring: the person reads it in the next digest. If a person sees the change on a \
screen, set visible and give a screenshot. Give epic only if your brief names it, or if the tool asks for it: the tool \
keeps the epic of the worktree. Do not guess it.
- raise: one item for each stop. The tool gives the IDs (D1, D2, ...): use only these. The result can name an open stop \
of another session about the same work: one question gets one card. Name an option by ID and key, such as D3a. Continue \
the work that a stop does not block.
- raise with stop "${DIRECTION}": the one direction check of an epic, before most of its work is built.
- update: change a decision when you refine it. Give the id and the changed fields. With another epic, the decision \
moves to it.
- rule: record the person's ruling when they give it. For an answer to a digest line, give id L14 and their words. Then \
do the work and log it.
- withdraw: close a decision that no longer applies. Give the reason in ruling.
- yours: list one concrete act with no choice left in it, with title, step, holds and only. It is no approval and no \
evidence of one. A raise asks "may I send it", and a yours item says "only you can send it": one act gets one of the \
two. The tool gives the IDs (Y1, Y2, ...).
- yours-done: close items by id, with outcome.
- list: return the open decisions and yours items of this worktree in full, the 5 latest closed decisions in one line \
each, and the messages of the person that have no reply. Use it after a compaction, and before you name an open ID that \
you did not raise in this context.

Only the session that the person talks to raises or lists an act. A subagent or an orchestration worker sends it to its \
coordinator, with the clause, its recommendation, the work that waits on it and whether the fault is live.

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
        'Each action but yours and yours-done, also list with a digest line: the directory of the epic in the log, such as "shop/previews". Take it from your brief. The ' +
        'tool keeps it for the worktree, from earlier sessions too: with no brief, leave it out until the tool asks.',
    },
    ids: {
      type: 'array',
      items: { type: 'string' },
      description: 'list: what to return in full, such as ["D12", "L14", "Y3"]. Not with before or limit.',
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
          id: { type: 'string', description: 'Such as D3. Required for update, rule and withdraw. rule also takes a digest line, such as L14. yours-done: such as Y3.' },
          title: { type: 'string', description: 'raise: one line. yours: what the person does, as a command to them. "Choose which account to sign in to", "Confirm the plan" and "Review #123" are questions, not acts. Required for both.' },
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
            description: 'One line: the pull requests and the work that wait on the ruling or on the act, or the one word "nothing". Required for raise and yours.',
          },
          live: { type: 'boolean', description: 'true for a fault that is live in production for users outside the staff.' },
          page: { type: 'string', description: 'The URL of a page with pictures. Required for a direction check.' },
          step: { type: 'string', description: `yours: what the person needs to do it, by the value of only. ${STEP_FORMS}.` },
          only: { type: 'string', enum: [...ACT_REASONS], description: 'yours: why no agent can do the act.' },
          outcome: { type: 'string', enum: [...ACT_OUTCOMES], description: 'yours-done: did when the person did the act, dropped when it is no longer needed.' },
          did: { type: 'string', description: 'log: what you did, in one sentence.' },
          why: { type: 'string', description: 'log: the reason, in one clause.' },
          other: { type: 'string', description: 'log: the option that you did not take.' },
          undo: { type: 'string', description: 'log: how to undo it, such as a command or the pull request to revert.' },
          ref: { type: 'string', description: 'log: the pull request, the commit or the file.' },
          kind: { type: 'string', enum: [...KINDS], description: 'log: gate is a release or feature gate.' },
          visible: { type: 'boolean', description: 'log: does a person see the change on a screen?' },
          look: { type: 'boolean', description: 'log: would the person want to see this choice now, before the next digest? The band and the pane of each session of the epic show it until they read it. It is a finished choice that stands with no answer. "Kept A pending your approval" is not one: it is a raise, or a choice that you still have to make. The tool refuses a did that ends with a question mark, but it cannot see each question: check the text yourself.' },
          screenshot: { type: 'string', description: 'log, visible: the absolute path of a PNG or JPEG.' },
          noScreenshot: { type: 'string', description: 'log, visible: why there is no screenshot.' },
          name: {
            type: 'string',
            description:
              'link: the coordinator of an epic gives each page of the epic that the person opens often, such as its progress page, once after the first publish. ' +
              'Not for a pull request, a ticket or a page of one task. This is the name that the band shows, such as "Ledger", with at most 20 characters. ' +
              'The page of the digest has the name "Choices" with no call.',
          },
          url: {
            type: 'string',
            description: 'link: the https URL of the page. A name that is registered gets the new URL. Leave url out only to remove the link.',
          },
          alarm: {
            type: 'string',
            enum: [...ALARMS],
            description:
              'log: shows the line in red, as a look line. waiver: you used an owner waiver. drift: the work left the plan. eval: an eval blocks.',
          },
        },
      },
    },
  },
  required: ['action'],
}
