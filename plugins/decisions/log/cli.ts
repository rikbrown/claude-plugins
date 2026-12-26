import { fork, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { SHARE_MISSING_EXIT } from './contract.ts'
import type { Answer } from './worker.ts'

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url))
const LIMIT_MS = Number(process.env.DECISIONS_LOG_TIMEOUT_MS) || 25_000
const DIGEST_LIMIT_MS = 5 * LIMIT_MS

// A file call on a stalled network mount does not end, and Node cannot exit while one of its threads waits for it. So
// the file work runs in a child, which this process can leave behind.
function ask(argv: string[]): Promise<Answer> {
  const worker = fork(WORKER, argv, { stdio: ['inherit', 'ignore', 'ignore', 'ipc'] })
  const { promise, resolve } = Promise.withResolvers<Answer>()
  const limitMs = argv[0] === 'digest' ? DIGEST_LIMIT_MS : LIMIT_MS
  const timer = setTimeout(() => {
    worker.kill('SIGKILL')
    worker.disconnect()
    worker.unref()
    resolve({
      exitCode: SHARE_MISSING_EXIT,
      text: `The log did not answer in ${limitMs / 1000} seconds. Continue the work, and log again later.`,
    })
  }, limitMs)
  worker.on('message', answer => resolve(answer as Answer))
  worker.on('exit', (code, signal) => resolve({ exitCode: 1, text: `The log command ended with ${code ?? signal}.` }))

  return promise.finally(() => clearTimeout(timer))
}

function runPublish(command: string, directory: string): Promise<number | null> {
  const { promise, resolve, reject } = Promise.withResolvers<number | null>()
  spawn('/bin/sh', ['-c', command, 'publish', directory], { stdio: 'inherit' }).on('error', reject).on('close', resolve)

  return promise
}

async function run(argv: string[]): Promise<Answer> {
  const answer = await ask(argv)
  if (!answer.built) return answer
  const { epic, directory, build, publish } = answer.built
  const exitCode = await runPublish(publish, directory)
  if (exitCode !== 0) {
    return { exitCode: 1, text: `The publish command ended with ${exitCode}. The lines of ${build} stay new.` }
  }
  const marked = await ask(['digest', '--epic', epic, '--published', build])

  return marked.exitCode === 0 ? { ...answer, text: `${answer.text}\nPublished, and marked as build ${build}.` } : marked
}

const { exitCode, text } = await run(process.argv.slice(2))
if (exitCode === 0) console.log(text)
else console.error(text)
process.exitCode = exitCode
