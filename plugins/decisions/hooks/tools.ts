import { ACTIONS } from './ledger'

export const REPLY_DESCRIPTION = `Shows your answer to the person in a highlighted box in the transcript. The band above the prompt \
names the answer until the person reads it, and the Decisions pane lists it.

Use it when you answer the person's question or request and more work follows in the same turn: tool calls, subagents \
or other text. The person then finds the answer above that work. When the answer is the last text of the turn, write \
it as prose: the mod shows the last text of a turn that the person's prompt starts as a reply, and text before a tool \
call dim.
- text: the answer, in markdown. Do not repeat it in your prose.
- question: what the person asked, in at most 10 words.

Do not use it for notes on your own work or for a decision: use the decisions tool. Only the session that the person \
talks to uses this tool. A subagent puts its answer in its report.`

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'The answer, in markdown.' },
    question: { type: 'string', description: 'What the person asked, in at most 10 words.' },
  },
  required: ['text'],
}

export const DESCRIPTION = `Keeps the ledger of the decisions that you ask the person to make in this worktree. The person reads them in \
the Decisions pane, sees the open IDs above the prompt, and jumps from the pane to the row where you raised each one.

Use it for each question that waits on the person's ruling and that you give an ID. Only the session that the person \
talks to raises decisions. A subagent or an orchestration worker sends its questions to its coordinator.
- raise: one item for each decision, with title, body, options and recommendation. The tool gives the IDs (D1, D2, ...) \
and returns them. Use only these IDs. Name an option by ID and key, such as D3a.
- update: change a decision when you refine it. Give the id and the changed fields.
- rule: record the person's ruling when they give it.
- withdraw: close a decision that no longer applies. Give the reason in ruling.
- list: return the open decisions of this worktree in full, and the 5 latest closed ones in one line each. Use it \
after a compaction, and before you name an open ID that you did not raise in this context. Give ids to read given \
decisions in full, of any status. Give before, and optionally limit, to page through older closed decisions.

The transcript shows each raised decision in full at the call. Do not repeat the body in your reply: name the IDs.`

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...ACTIONS] },
    ids: {
      type: 'array',
      items: { type: 'string' },
      description: 'list: the decisions to return in full, such as ["D12"]. Not with before or limit.',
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
          id: { type: 'string', description: 'Such as D3. Required for update, rule and withdraw. Not for raise.' },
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
        },
      },
    },
  },
  required: ['action'],
}
