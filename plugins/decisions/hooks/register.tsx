import type { Register } from 'claude-code'

import { COMMAND, registerDecisionHooks } from './decisionHooks'
import { registerDecisionViews } from './decisionViews'
import { sweep } from './epicLog'
import { load } from './ledgerStore'
import { NEXT_REPLY_COMMAND, registerReplyHooks } from './replyHooks'
import { DESCRIPTION, INPUT_SCHEMA, REPLY_DESCRIPTION, REPLY_SCHEMA } from './tools'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'decisions', description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false })
    await $.tool.register({
      name: 'reply',
      description: REPLY_DESCRIPTION,
      inputSchema: REPLY_SCHEMA,
      isDeferred: false,
    })
    await $.command.register({
      name: COMMAND,
      description:
        'Show or hide the Decisions pane; `/decisions D3` shows D3, `/decisions M7` shows your message M7 and its replies, and each jumps to its row',
    })
    await $.command.register({
      name: NEXT_REPLY_COMMAND,
      description:
        'Jump to the oldest unread reply; with none unread, to the newest reply, then each older one in turn. Bind it to a key as `command:next-reply`',
    })
    // After the start: a share that does not answer must not hold the first prompt.
    $.clock.after(0, () => sweep($).catch(() => undefined))
    await load($)

    return next(e)
  })

  registerDecisionHooks(on)
  registerReplyHooks(on)
  registerDecisionViews(on)
}
