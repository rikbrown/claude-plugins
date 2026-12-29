// isExact is false when the shell still has to expand the word.
type Word = { text: string; isExact: boolean }

export type OrcaMail = { to: string } | { replyTo: string }

export type OrcaMessage = { id: string; run_id?: string | null; from_handle?: string; type?: string; payload?: unknown }

const ORCA = /(?:^|\/)orca(?:-dev|-ide)?$/
const TERMINAL = /^term_[\w-]+$/
const TALK = new Set(['status', 'question', 'handoff'])
// The flags of plain mail. Any other one can make it the mail of a task, so a command that has one is left alone.
const SWITCHES = new Set(['--interrupt', '--json', '--full'])
const PLAIN_FLAGS = {
  send: new Set(['--to', '--subject', '--body', '--body-file', '--type', '--priority', '--from', '--on', '--delivery']),
  reply: new Set(['--id', '--body', '--body-file', '--from']),
}
const NO_RUN = 'run_unbound'

export function findOrcaMail(script: string): OrcaMail[] {
  return readCommands(script).flatMap((words): OrcaMail[] => {
    const at = words.findIndex(({ text }, index) => index > 0 && text === 'orchestration' && isOrca(words[index - 1]))
    const verb = at > 0 ? words[at + 1]?.text : undefined
    if (verb !== 'send' && verb !== 'reply') {
      return []
    }
    const flags = readFlags(words.slice(at + 2), PLAIN_FLAGS[verb])
    const receiver = flags?.get(verb === 'send' ? '--to' : '--id')
    if (!flags || !receiver?.isExact) {
      return []
    }
    if (verb === 'reply') {
      return [{ replyTo: receiver.text }]
    }

    return TERMINAL.test(receiver.text) && TALK.has(flags.get('--type')?.text ?? 'status') ? [{ to: receiver.text }] : []
  })
}

export function talkSender(messages: readonly OrcaMessage[], id: string): string | undefined {
  const message = messages.find(known => known.id === id)
  const isTalk = message?.run_id === NO_RUN && !message.payload && TALK.has(message.type ?? '')

  return isTalk && TERMINAL.test(message.from_handle ?? '') ? message.from_handle : undefined
}

function readFlags(words: readonly Word[], known: ReadonlySet<string>): Map<string, Word> | undefined {
  const flags = new Map<string, Word>()
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]
    if (!word?.text.startsWith('-') || SWITCHES.has(word.text)) {
      continue
    }
    const [, name = word.text, inline] = /^(--[a-z-]+)=(.*)$/s.exec(word.text) ?? []
    const value = inline === undefined ? words[(at += 1)] : { ...word, text: inline }
    if (!known.has(name) || !value) {
      return undefined
    }
    flags.set(name, value)
  }

  return flags
}

const isOrca = (word: Word | undefined): boolean =>
  word !== undefined && (word.isExact ? ORCA.test(word.text) : /^\$\{?\w*ORCA\w*(?::?-[^}]*)?\}?$/.test(word.text))

// Reads enough of the shell grammar to split a script into commands. It throws on an open quote.
function readCommands(script: string): Word[][] {
  const commands: Word[][] = []
  const heredocs: { end: string; isIndented: boolean }[] = []
  let at = 0

  function until(end: string): string {
    const stop = script.indexOf(end, at)
    if (stop < 0) {
      throw new Error(`no closing ${end}`)
    }
    const text = script.slice(at, stop)
    at = stop + end.length

    return text
  }

  function skipHeredocs(): void {
    for (const { end, isIndented } of heredocs.splice(0)) {
      let line: string | undefined
      while (at < script.length && line !== end) {
        const stop = script.indexOf('\n', at)
        line = script.slice(at, stop < 0 ? script.length : stop)
        line = isIndented ? line.replace(/^\t+/, '') : line
        at = stop < 0 ? script.length : stop + 1
      }
    }
  }

  function readList(close?: string): void {
    let words: Word[] = []
    let word: Word | undefined
    let heredoc: { isIndented: boolean } | undefined

    const add = (text: string, isExact = true) => {
      word = { text: (word?.text ?? '') + text, isExact: (word?.isExact ?? true) && isExact }
    }
    const endWord = () => {
      if (word && heredoc) {
        heredocs.push({ end: word.text, ...heredoc })
        heredoc = undefined
      } else if (word) {
        words.push(word)
      }
      word = undefined
    }
    const endCommand = () => {
      endWord()
      commands.push(words)
      words = []
    }
    const readExpansion = () => {
      if (script.startsWith('$(', at)) {
        at += 2
        readList(')')
        add('$()', false)
      } else if (script[at] === '`') {
        at += 1
        readList('`')
        add('$()', false)
      } else if (script.startsWith('${', at)) {
        add(`${until('}')}}`, false)
      } else {
        const [name] = /^\$(?:\w+|[@*#?$!-])?/.exec(script.slice(at, at + 200)) ?? ['$']
        at += name.length
        add(name, name === '$')
      }
    }

    while (at < script.length) {
      const char = script[at] ?? ''
      if (char === close) {
        at += 1
        endCommand()

        return
      }
      if (char === '\\') {
        if (script[at + 1] !== '\n') {
          add(script[at + 1] ?? '')
        }
        at += 2
      } else if (char === "'") {
        at += 1
        add(until("'"))
      } else if (char === '"') {
        at += 1
        add('')
        while (script[at] !== '"') {
          const inner = script[at]
          if (inner === undefined) {
            throw new Error('no closing "')
          }
          if (inner === '$' || inner === '`') {
            readExpansion()
          } else if (inner === '\\') {
            const next = script[at + 1] ?? ''
            add(next === '\n' ? '' : '"\\$`'.includes(next) ? next : `\\${next}`)
            at += 2
          } else {
            add(inner)
            at += 1
          }
        }
        at += 1
      } else if (script.startsWith("$'", at)) {
        at += 2
        const start = at
        while (at < script.length && script[at] !== "'") {
          at += script[at] === '\\' ? 2 : 1
        }
        add(script.slice(start, at), !script.slice(start, at).includes('\\'))
        at += 1
      } else if (char === '$' || char === '`') {
        readExpansion()
      } else if (char === '#' && !word) {
        at = script.indexOf('\n', at) < 0 ? script.length : script.indexOf('\n', at)
      } else if (char === '\n') {
        endCommand()
        at += 1
        skipHeredocs()
      } else if (char === ' ' || char === '\t' || char === '\r') {
        endWord()
        at += 1
      } else if (char === '<' || char === '>' || script.startsWith('&>', at)) {
        endWord()
        const [redirect] = /^(?:<<<|<<-?|[<>&]+)/.exec(script.slice(at, at + 3)) ?? [char]
        at += redirect.length
        heredoc = redirect === '<<' || redirect === '<<-' ? { isIndented: redirect === '<<-' } : undefined
      } else if (char === '(') {
        endCommand()
        at += 1
        readList(')')
      } else if (char === ';' || char === '&' || char === '|' || char === ')') {
        endCommand()
        at += 1
      } else {
        add(char)
        at += 1
      }
    }
    if (close) {
      throw new Error(`no closing ${close}`)
    }
    endCommand()
  }

  readList()

  return commands
}
