import type { Alarm } from '../types/index.d.ts'
import { KINDS, LIKELY_KINDS, holdsLine, isLook, isUrl, plural, splitTitle, stopWords } from './contract.ts'
import { numberByLine } from './digests.ts'
import { openStops, raisesByClause } from './store.ts'
import type { Run } from './digests.ts'
import type { Epic, StoredLine, StoredRuling, StoredStop } from './store.ts'

const ALARM_WORDS: Record<Alarm, string> = { waiver: 'Owner waiver.', drift: 'Drift.', eval: 'Evals.' }
const PASSED_AS_LIKELY = -1

const isLikely = (line: StoredLine) => line.visible || LIKELY_KINDS.includes(line.kind)
const rank = (line: StoredLine) => (line.visible ? PASSED_AS_LIKELY : KINDS.indexOf(line.kind))

// Visible lines first, then by kind; the newest line first inside one kind.
const byRank = (left: StoredLine, right: StoredLine) => rank(left) - rank(right) || right.at - left.at

const isRed = (line: StoredLine) => line.alarm !== undefined

export type Groups = { look: StoredLine[]; likely: StoredLine[]; routine: StoredLine[] }

export function groupLines(lines: StoredLine[]): Groups {
  const calm = lines.filter(line => !isLook(line)).sort(byRank)

  return {
    look: lines.filter(isLook).sort((left, right) => Number(isRed(right)) - Number(isRed(left)) || right.at - left.at),
    likely: calm.filter(isLikely),
    routine: calm.filter(line => !isLikely(line)),
  }
}

export const inOrder = ({ look, likely, routine }: Groups) => [...look, ...likely, ...routine]
export const redLines = ({ look }: Groups) => look.filter(isRed)

export type Digest = { number: number; at: number; lines: StoredLine[] }

// The published digests, oldest first, each with the lines that it showed first; and the lines that none has shown.
const publishedRuns = (epic: Epic) => epic.runs.filter(run => run.end?.outcome === 'published')

export function splitDigests(epic: Epic): { earlier: Digest[]; fresh: StoredLine[] } {
  const shown = new Set<string>()
  const earlier = publishedRuns(epic).map(({ at, end }, index) => {
    const ids = new Set(end!.lines)
    const lines = epic.lines.filter(line => ids.has(line.id) && !shown.has(line.id))
    for (const line of lines) shown.add(line.id)

    return { number: index + 1, at, lines }
  })

  return { earlier, fresh: epic.lines.filter(line => !shown.has(line.id)) }
}

// The run that touched the live page last. One that ended after a later run had started comes after that run.
export const lastShown = (epic: Epic): Run | undefined =>
  epic.runs
    .filter(({ end }) => end !== null && end.outcome !== 'unchanged')
    .toSorted((left, right) => left.end!.latest - right.end!.latest || right.number - left.number)
    .at(-1)

const lineRulings = (epic: Epic) =>
  new Map(epic.rulings.map(ruling => [epic.numbers.get(Number(ruling.line.slice(1))), ruling]))

// The look lines of each session in the whole epic, and how many of them the person ruled on.
function looksBySession(epic: Epic): string[] {
  const rulingOf = lineRulings(epic)
  const looks = Map.groupBy(epic.lines.filter(isLook), line => line.session)

  return [...looks]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([session, lines]) => {
      const ruled = lines.filter(line => rulingOf.has(line.id)).length

      return `${session} ${lines.length}${ruled > 0 ? ` (${ruled} with a ruling)` : ''}`
    })
}

export function newRulings(epic: Epic): StoredRuling[] {
  const shown = new Set(publishedRuns(epic).flatMap(run => run.end!.rulings))

  return epic.rulings.filter(ruling => !shown.has(ruling.id))
}

// The IDs of the lines that the person has not seen in this form: the new ones, and those with a new ruling. Only these
// have their pictures, so a page does not grow with its epic.
export function newsOf(epic: Epic): Set<string> {
  const fresh = new Set(splitDigests(epic).fresh)
  const rulings = new Set(newRulings(epic))
  const rulingOf = lineRulings(epic)
  const isNews = (line: StoredLine) => fresh.has(line) || rulings.has(rulingOf.get(line.id)!)

  return new Set(epic.lines.filter(isNews).map(line => line.id))
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (text: string) => text.replace(/[&<>"']/g, character => ENTITIES[character]!)

const reference = (text: string) =>
  isUrl(text) ? `<a href="${escape(text)}">${escape(text.replace(/^https?:\/\//, ''))}</a>` : escape(text)

export const dateTime = (at: number) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    .format(at)
    .replace(' at ', ', ')

const STYLE = `*{box-sizing:border-box}:root{color-scheme:light dark;--plane:light-dark(#f9f9f9,#0b0b0b);--surface:light-dark(#fff,#191919);--ink:light-dark(#191919,#efefef);--ink2:light-dark(#666,#9c9c9c);--grid:light-dark(#e7e7e7,#303030);--accent:light-dark(#1f6fc9,#4a9df0);--crit:light-dark(#c93030,#eb6263);--wash:light-dark(#edf5fd,#16202b)}
body{margin:0;font:15px/1.5 system-ui,sans-serif;background:var(--plane);color:var(--ink);overflow-wrap:anywhere}
main{max-width:720px;margin:0 auto;padding:24px 14px 64px}h1{font-size:25px;line-height:1.2;margin:0 0 6px}
p{margin:0 0 6px;color:var(--ink2);font-size:14px}
h2{margin:0;padding:18px 16px 6px;font-size:12px;color:var(--ink2);text-transform:uppercase;letter-spacing:.06em}
section,details{background:var(--surface);border:1px solid var(--grid);border-radius:10px;overflow:hidden;margin-top:16px}
article{display:grid;grid-template-columns:minmax(36px,auto) minmax(0,1fr);gap:4px 10px;padding:12px 16px;border-top:1px solid var(--grid)}
h2+article{border-top:0}article>span{white-space:nowrap;color:var(--ink2);font-variant-numeric:tabular-nums}
article img{display:block;grid-column:1/-1;max-width:100%;max-height:440px;border-radius:6px;border:1px solid var(--grid);margin-bottom:6px}
strong{font-weight:600}small{display:block;color:var(--ink2);font-size:13.5px;margin-top:2px}small.undo{color:var(--ink)}
.red{border-left:3px solid var(--crit)}.red b{color:var(--crit)}.changed{background:var(--wash)}.changed s{color:var(--ink2)}
.changed em{color:var(--accent);font-style:normal;font-weight:600}a{color:var(--accent)}
summary{padding:12px 16px;cursor:pointer;color:var(--ink2);font-size:14px}`

// `pictures`: the files that the directory of the page holds.
type Context = {
  numberOf: Map<string, number>
  rulingOf: Map<string | undefined, StoredRuling>
  news: Set<string>
  pictures: ReadonlySet<string>
}

function lineHtml(line: StoredLine, { numberOf, rulingOf, news, pictures }: Context): string {
  const number = numberOf.get(line.id)!
  const ruling = rulingOf.get(line.id)
  const classes = [line.alarm && 'red', ruling && 'changed'].filter(Boolean).join(' ')
  const alarm = line.alarm ? `<b>${ALARM_WORDS[line.alarm]}</b> ` : ''
  const did = `${alarm}<strong>${escape(line.did)}</strong>`
  const shot = line.shot && news.has(line.id) ? line.shot : null
  const picture = shot && pictures.has(shot) ? `<img src="shots/${escape(shot)}" alt="Screenshot of L${number}" loading="lazy">` : ''

  return [
    `<article id="L${number}"${classes ? ` class="${classes}"` : ''}>`,
    `${picture}<span>L${number}</span>`,
    `<div>${ruling ? `<s>${did}</s><br><em>Changed by you:</em> ${escape(ruling.ruling)}` : did}`,
    `<small class="undo">Undo: ${escape(line.undo)}</small>`,
    `<small>Why: ${escape(line.why)}</small><small>Not taken: ${escape(line.other)}</small>`,
    line.noScreenshot ? `<small>No screenshot: ${escape(line.noScreenshot)}</small>` : '',
    shot && !picture ? '<small>Picture not available</small>' : '',
    `<small>${reference(line.ref)} · ${escape(line.session)}</small></div></article>`,
  ].join('')
}

function stopHtml(stop: StoredStop): string {
  const { text, isLive } = splitTitle(stop.title)

  return [
    `<article${isLive ? ' class="red"' : ''}><span>${escape(stop.decision)}</span>`,
    `<div>${isLive ? '<b>LIVE:</b> ' : ''}<strong>${escape(text)}</strong>`,
    `<small class="undo">${stopWords(stop.stop)}: ${escape(stop.because)}</small>`,
    stop.holds === null ? '' : `<small>${escape(holdsLine(stop.holds))}</small>`,
    stop.recommendation ? `<small>Recommended: ${escape(stop.recommendation)}</small>` : '',
    stop.page ? `<small>${reference(stop.page)}</small>` : '',
    `<small>Open since ${dateTime(stop.raisedAt)} · ${escape(stop.session)}</small></div></article>`,
  ].join('')
}

const section = (heading: string, rows: string[]) =>
  rows.length === 0 ? '' : `<h2>${heading} (${rows.length})</h2>${rows.join('')}`

export function pageHtml(name: string, epic: Epic, at: number, pictures: ReadonlySet<string>): string {
  const { earlier, fresh } = splitDigests(epic)
  const groups = groupLines(fresh)
  const rulingOf = lineRulings(epic)
  const news = newsOf(epic)
  const context: Context = { numberOf: numberByLine(epic.numbers), rulingOf, news, pictures }
  const row = (line: StoredLine) => lineHtml(line, context)
  const { live, work, nothing, all } = openStops(epic.stops)
  const example = inOrder(groups)[0]
  const raises = raisesByClause(epic.stops)
  const looks = looksBySession(epic)
  const red = redLines(groups)
  const counts = [
    `Digest ${earlier.length + 1}`,
    dateTime(at),
    plural(fresh.length, 'new line'),
    ...(red.length > 0 ? [`${red.length} red`] : []),
    plural(all.length, 'open stop'),
    ...(live.length > 0 ? [`${live.length} live`] : []),
  ]
  const body = [
    section('Live in production', live.map(stopHtml)),
    section('Look', groups.look.map(row)),
    section('Most likely to change', groups.likely.map(row)),
    section('Routine', groups.routine.map(row)),
    section('Open stops', [...work, ...nothing].map(stopHtml)),
  ].join('')

  const shown = earlier.filter(({ lines }) => lines.length > 0).toReversed()
  const folded = shown.map(({ number, at: publishedAt, lines }) => {
    const rows = inOrder(groupLines(lines))
    const changed = rows.filter(line => rulingOf.has(line.id))
    const isNews = rows.some(line => news.has(line.id))
    const summary = [`Digest ${number}`, dateTime(publishedAt), plural(lines.length, 'line')]
    if (changed.length > 0) summary.push(`${changed.length} changed by you`)

    return `<details${isNews ? ' open' : ''}><summary>${summary.join(' · ')}</summary>${rows.map(row).join('')}</details>`
  })

  return [
    '<!doctype html><html lang="en-GB"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escape(name)}</title><style>${STYLE}</style><main><h1>${escape(name)}</h1><p>${counts.join(' · ')}</p>`,
    example ? `<p>To change a line, answer with its number, such as "L${context.numberOf.get(example.id)}: undo it".</p>` : '',
    raises.length > 0 ? `<p>Raised in this epic: ${raises.map(([words, count]) => `${escape(words)} ${count}`).join(' · ')}</p>` : '',
    looks.length > 0 ? `<p>Look lines of this epic: ${looks.map(escape).join(' · ')}</p>` : '',
    epic.damaged.length > 0 ? `<p>Not readable: ${epic.damaged.map(escape).join(', ')}</p>` : '',
    body ? `<section>${body}</section>` : '',
    ...folded,
    '</main></html>\n',
  ].join('\n')
}
