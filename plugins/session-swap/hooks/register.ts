import type { Register } from 'claude-code'

import { guardSettings, refuseRewrite } from './rewriteGuard'
import { listen, newState, readStop, trackMonitor } from './swapAgent'

const SEALED = 'session-swap is starting this session again in a new process. Send the prompt again in a few seconds.'

export const register: Register = (on, options) => {
  const settings = guardSettings(options)
  const swap = newState()

  // Edit is not here: on Claude Code 2.1.358 its result keeps no copy of a file above about 16 KB.
  on('tool.call', { tool: ['Write', 'NotebookEdit'] }, async ($, e, next) => {
    const deny = await refuseRewrite($, e.tool, e.tool === 'NotebookEdit' ? e.notebook_path : e.file_path, settings)
    return deny === undefined ? next(e) : { deny }
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (e.isInteractive) await listen($, swap)
    return started
  })

  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const answer = await next(e)
    trackMonitor(swap, e, answer.result)
    return answer
  })

  on('classic.Stop', ($, e, next) => {
    readStop(swap, e)
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)
    swap.compaction = 'running'
    try {
      const result = await next(e)
      swap.compaction = result.messages === undefined ? 'failed' : 'done'
      return result
    } catch (error) {
      swap.compaction = 'failed'
      throw error
    }
  })

  on('prompt.submit', async ($, e, next) => {
    if (swap.isSealed) return { drop: SEALED }
    const entered = await next(e)
    if (entered.drop === undefined && swap.mailToken !== undefined && e.text.includes(swap.mailToken)) swap.hasMail = true
    return entered
  })
}
