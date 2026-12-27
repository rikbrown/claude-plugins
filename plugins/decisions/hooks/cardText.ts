import { isLive, joinBody, joinTitle, splitBody, splitTitle, textError } from '../log/contract.ts'
import type { Decision } from '../types'

type Given = { title?: unknown; body?: unknown; live?: unknown; holds?: unknown }
type Stored = Pick<Decision, 'title' | 'body'>
type CardText = Partial<Stored> & { errors: string[]; isHoldsGiven: boolean }

// The title and the body that the ledger stores for the fields of an item, each when the item changes it, and what is
// wrong with the fields. A mark that the item does not name stays as `current` has it.
export function cardText({ title, body, live, holds }: Given, current: Stored | null): CardText {
  const errors: string[] = []
  const check = (field: 'title' | 'body' | 'holds', value: unknown) => {
    const error = value === undefined ? null : textError(field, value)
    if (error !== null) errors.push(error)

    return value === undefined || error !== null ? undefined : (value as string).trim()
  }
  const checkLength = (field: 'title' | 'body', text: string, mark: string) => {
    const error = textError(field, text)
    if (error !== null) errors.push(`${error.slice(0, -1)}, ${mark} included.`)

    return text
  }
  const result: CardText = { errors, isHoldsGiven: holds !== undefined }

  const newTitle = check('title', title)
  const given = newTitle === undefined ? null : splitTitle(newTitle)
  if (live !== undefined && typeof live !== 'boolean') errors.push('live must be true or false.')
  else if (given?.text === '') errors.push('title is empty.')
  else if (given && isLive(given.text)) errors.push('title has "LIVE:" twice.')
  else if (live === false && given?.isLive) errors.push('live is false, but the title starts with "LIVE:". Make them agree.')
  else {
    const was = current && splitTitle(current.title)
    const text = given?.text ?? was?.text
    const isMarked = live ?? (given?.isLive || was?.isLive || false)
    if (text !== undefined && (given || live !== undefined)) result.title = checkLength('title', joinTitle(text, isMarked), '"LIVE:"')
  }

  const newBody = check('body', body)
  const parts = newBody === undefined ? null : splitBody(newBody)
  if (parts !== null && parts.holds !== null) result.isHoldsGiven = true
  const field = check('holds', holds)
  const line = parts === null || parts.holds === null ? undefined : check('holds', parts.holds)
  if (field?.includes('\n')) errors.push('holds must be one line.')
  else if (field !== undefined && line !== undefined && field !== line) errors.push('holds and the last body line "Holds:" differ. Give one of them.')
  else if (parts?.text === '') errors.push('body is empty.')
  else if (parts && splitBody(parts.text).holds !== null) errors.push('body ends with two "Holds:" lines. Keep one.')
  else {
    const was = current && splitBody(current.body)
    const text = parts?.text ?? was?.text
    if (text !== undefined && (parts || field !== undefined)) {
      result.body = checkLength('body', joinBody(text, field ?? line ?? was?.holds ?? null), 'its "Holds:" line')
    }
  }

  return result
}
