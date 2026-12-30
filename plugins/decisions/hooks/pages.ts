import type { Page, PageList } from '../types'
import { dayTime } from './text'

export const EMPTY_PAGES: PageList = { epic: null, items: [] }

export function pagesText({ items }: PageList): string | null {
  if (items.length === 0) return null
  const texts = items.map(({ name, url, digest }) => `- ${name}: ${url}${digest ? ` (digest ${digest.number})` : ''}`)

  return [`Page links of the epic (${items.length}):`, ...texts].join('\n')
}

export const digestText = ({ number, at, fresh }: NonNullable<Page['digest']>, now: number) =>
  `digest ${number}, ${dayTime(at, now)} · ${fresh === 0 ? 'nothing' : fresh} new since`

export const linkLabel = ({ name }: Page) => `${name} ↗`

// The links that fit in this number of places, and how many are left out. Their count takes the last place.
export function placeLinks(items: Page[], places: number): { shown: Page[]; rest: number } {
  const shown = items.length <= places ? items : items.slice(0, places - 1)

  return { shown, rest: items.length - shown.length }
}
