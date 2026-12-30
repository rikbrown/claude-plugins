import { fork, spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { SHARE_MISSING_EXIT, isPageUrl } from './contract.ts'
import { BUILD_LIMIT_MS, LIMIT_MS, PUBLISH_LIMIT_MS } from './limits.ts'
import type { Answer, Job } from './worker.ts'

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url))
const ERRORS_MAX = 2000

// A file call on a stalled network mount does not end, and Node cannot exit while one of its threads waits for it. So
// the file work runs in a child, which this process can leave behind.
function ask(job: Job, limitMs: number): Promise<Answer> {
  // In a process group of its own: a Ctrl-C ends no write halfway, and a digest can still record its end.
  const worker = fork(WORKER, [JSON.stringify(job)], { stdio: ['inherit', 'ignore', 'pipe', 'ipc'], detached: true })
  let errors = ''
  worker.stderr!.setEncoding('utf8').on('data', chunk => (errors = (errors + chunk).slice(-ERRORS_MAX)))
  const { promise, resolve } = Promise.withResolvers<Answer>()
  const timer = setTimeout(() => {
    worker.kill('SIGKILL')
    worker.disconnect()
    worker.stderr!.destroy()
    worker.unref()
    resolve({
      exitCode: SHARE_MISSING_EXIT,
      text: `The log did not answer in ${limitMs / 1000} seconds.`,
    })
  }, limitMs)
  worker.on('message', answer => resolve(answer as Answer))
  // `close`, not `exit`: the errors are then complete.
  worker.on('close', (code, signal) => resolve({ exitCode: 1, text: `The log command ended with ${code ?? signal}. ${errors}`.trim() }))

  return promise.finally(() => clearTimeout(timer))
}

// Longer than each URL that a link takes, with its colours: a longer line is none.
const LINE_MAX = 4000
// A process that left the group of the publish command can hold its output open.
const OUTPUT_GRACE_MS = 1000

// Finds the last line of an output that is a page URL.
function urlFinder() {
  const decoder = new StringDecoder('utf8')
  let rest = ''
  let isTooLong = false
  let url: string | null = null
  const take = (line: string) => {
    const isWhole = !isTooLong && line.length <= LINE_MAX
    isTooLong = false
    if (!isWhole) return
    const text = stripVTControlCharacters(line).trim()
    if (isPageUrl(text)) url = text
  }

  return {
    add(chunk: Buffer) {
      const lines = (rest + decoder.write(chunk)).split(/[\r\n]/)
      rest = lines.pop()!
      lines.forEach(take)
      if (rest.length > LINE_MAX) {
        rest = ''
        isTooLong = true
      }
    },
    end(): string | null {
      take(rest + decoder.end())

      return url
    },
  }
}

type Published = { failure: string | null; url: string | null }

// `failure`: why the publish failed, or null. `url`: the last line of its output that is a page URL. The command gets a
// process group of its own, so that the time limit and a signal end its children too. Only a SIGKILL of this process
// leaves them, with no time limit.
function runPublish(command: string, directory: string, stop: AbortSignal): Promise<Published> {
  if (stop.aborted) return Promise.resolve({ failure: 'did not start: a signal stopped the digest', url: null })
  const { promise, resolve } = Promise.withResolvers<Published>()
  const finder = urlFinder()
  const child = spawn('/bin/sh', ['-c', command, 'publish', directory], {
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true,
  })
  const kill = () => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // The group has no process left.
    }
  }
  stop.addEventListener('abort', kill)
  const timer = setTimeout(kill, PUBLISH_LIMIT_MS)
  let isRead = true
  const resume = () => child.stdout.resume()
  child.stdout.on('data', (chunk: Buffer) => {
    finder.add(chunk)
    // A caller that reads slowly holds the command back, as with an output that the command inherits.
    if (isRead && !process.stdout.write(chunk) && child.exitCode === null && child.signalCode === null) child.stdout.pause()
  })
  process.stdout.on('drain', resume)
  // A caller that stops reading must not end this process before the digest has its end.
  process.stdout.on('error', () => {
    isRead = false
    resume()
  })
  child.on('error', error => resolve({ failure: `did not start: ${error.message}`, url: null }))
  child.on('exit', () => {
    kill()
    resume()
    setTimeout(() => child.stdout.destroy(), OUTPUT_GRACE_MS).unref()
  })
  child.on('close', (code, signal) => resolve({ failure: code === 0 ? null : `ended with ${code ?? signal}`, url: finder.end() }))

  return promise.finally(() => clearTimeout(timer))
}

// With a handler, the first signal ends the publish and not this process, which then records the failure. In the build
// it takes effect when the build ends.
function stopSignal(): AbortSignal {
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => stop.abort())

  return stop.signal
}

async function run(argv: string[]): Promise<Answer> {
  if (argv[0] !== 'digest') return ask({ argv }, LIMIT_MS)
  const stop = stopSignal()
  const answer = await ask({ argv }, BUILD_LIMIT_MS)
  if (!answer.built) return answer
  const { directory, publish, end } = answer.built
  const { failure, url } = await runPublish(publish, directory, stop)
  await rm(directory, { recursive: true, force: true })
  const ended = await ask({ end: { ...end, outcome: failure === null ? 'published' : 'failed', url } }, LIMIT_MS)
  if (failure !== null) return { exitCode: 1, text: `The publish command ${failure}. The lines stay new.` }
  if (ended.exitCode !== 0) {
    return { ...ended, text: `The page is published, but its lines stay new: ${ended.text}` }
  }

  const recorded = url === null ? 'No line of the output is an https URL: the link of the page stays as it was.' : `The recorded URL of the page: ${url}`

  return { exitCode: 0, text: `${answer.text}\nPublished.\n${recorded}` }
}

// What to do after a failure that can pass. The tool has its own words for `write`.
const ADVICE: Record<string, string> = {
  add: ' Continue the work, and log again later.',
  rule: ' Continue the work, and record the ruling again later.',
  link: ' Continue the work, and send the link again later.',
  links: ' Try again later.',
  show: ' Try again later.',
  digest: ' Run digest again later.',
}

const argv = process.argv.slice(2)
const { exitCode, text } = await run(argv)
if (exitCode === 0) console.log(text)
else console.error(text + (exitCode === 2 ? '' : (ADVICE[argv[0] ?? ''] ?? '')))
process.exitCode = exitCode
