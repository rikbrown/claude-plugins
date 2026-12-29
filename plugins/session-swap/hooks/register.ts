import type { Register } from 'claude-code'

import { guardSettings, refuseRewrite } from './rewriteGuard'

export const register: Register = (on, options) => {
  const settings = guardSettings(options)

  // Edit is not here: on Claude Code 2.1.358 its result keeps no copy of a file above about 16 KB.
  on('tool.call', { tool: ['Write', 'NotebookEdit'] }, async ($, e, next) => {
    const deny = await refuseRewrite($, e.tool, e.tool === 'NotebookEdit' ? e.notebook_path : e.file_path, settings)
    return deny === undefined ? next(e) : { deny }
  }).catch(($, e, next) => next(e))
}
