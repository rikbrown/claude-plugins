import type { Register } from 'claude-code'

import { readLetters } from './letters'

export const register: Register = on => {
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { origin, isExpanded, text } = e.props
    const isMail = origin.kind === 'plugin' && origin.name === 'session-mail'
    const letters = isMail && !isExpanded ? readLetters(text) : []
    if (letters.length === 0) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {letters.map(letter => (
          <Text dimColor wrap="truncate-end">{`✉ ${letter.from}: ${letter.text.replace(/\s+/g, ' ').trim()}`}</Text>
        ))}
      </Box>
    )
  })
}
