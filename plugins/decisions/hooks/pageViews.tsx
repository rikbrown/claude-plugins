import type { EngineInterface, RenderElement } from 'claude-code'

import type { PageList } from '../types'
import { digestText, linkLabel, placeLinks } from './pages'

type Ui = ReturnType<EngineInterface['ui']['resolve']>

// One cell of the band. `text`: what the element draws, so that the width of the band is known.
export type Cell = { text: string; element: RenderElement }

const CELL_GAP = 1
const LINK_PLACES = [3, 2]

export const widthOf = (cells: Cell[]) => cells.reduce((width, { text }) => width + text.length + CELL_GAP, 0)

// `isAfterCells`: a dot also comes before the first of them.
export const separated = ({ Text }: Ui, cells: Cell[], isAfterCells = false): Cell[] =>
  cells.flatMap((cell, index) => (isAfterCells || index > 0 ? [{ text: '·', element: <Text dimColor>·</Text> }, cell] : [cell]))

export const cellRow = ({ Box }: Ui, cells: Cell[], flexShrink = 1) => (
  <Box flexDirection="row" gap={CELL_GAP} flexShrink={flexShrink}>
    {cells.map(({ element }) => element)}
  </Box>
)

// The page links that fit in `room` columns. None when two places do not fit: the links leave the band before a count.
export function linkCells(ui: Ui, { items }: PageList, room: number, open: () => void): Cell[] {
  const { Button, Link, Text } = ui
  const choices = LINK_PLACES.map(places => {
    const { shown, rest } = placeLinks(items, places)
    const links = shown.map(page => ({
      text: linkLabel(page),
      element: (
        <Text wrap="truncate-end">
          <Link href={page.url} label={linkLabel(page)} />
        </Text>
      ),
    }))
    const count = `+${rest}`
    const more = {
      text: count,
      element: (
        <Button key="band-pages" plain onPress={open}>
          <Text>{count}</Text>
        </Button>
      ),
    }

    return separated(ui, rest > 0 ? [...links, more] : links)
  })

  return choices.find(cells => widthOf(cells) <= room) ?? []
}

// The group of the pane. A URL is shown in full, so that it can be read and copied where a link does not open.
export function pageGroup({ Box, Link, Text }: Ui, { items }: PageList, now: number): RenderElement[] {
  if (items.length === 0) return []
  const width = Math.max(...items.map(({ name }) => name.length))

  return [
    <Text dimColor>Pages · {items.length}</Text>,
    ...items.map(({ name, url, digest }) => (
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <Text bold>{name.padEnd(width)}</Text>
        <Text>
          <Link href={url} label={url} />
        </Text>
        {digest ? <Text dimColor>{digestText(digest, now)}</Text> : null}
      </Box>
    )),
  ]
}

// The transcript row of a link call.
export const linkRows = ({ Box, Text }: Ui, items: Record<string, unknown>[]): RenderElement => (
  <Box flexDirection="column">
    {items.map(({ name, url }) => (
      <Text dimColor>
        {url === undefined || url === null ? `· link removed  ${String(name ?? '')}` : `· linked  ${String(name ?? '')}  ${String(url)}`}
      </Text>
    ))}
  </Box>
)
