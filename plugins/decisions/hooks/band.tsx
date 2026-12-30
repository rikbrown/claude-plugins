import type { EngineInterface, RenderElement } from 'claude-code'

export type Ui = ReturnType<EngineInterface['ui']['resolve']>

// One cell of the band. `text`: what the element draws, so that the width of the band is known.
export type Cell = { text: string; element: RenderElement }

export const CELL_GAP = 1

export const widthOf = (cells: Cell[]) => cells.reduce((width, { text }) => width + text.length + CELL_GAP, -CELL_GAP)

// `isAfterCells`: a dot also comes before the first of them.
export const separated = ({ Text }: Ui, cells: Cell[], isAfterCells = false): Cell[] =>
  cells.flatMap((cell, index) => (isAfterCells || index > 0 ? [{ text: '·', element: <Text dimColor>·</Text> }, cell] : [cell]))

export const cellRow = ({ Box }: Ui, cells: Cell[], flexShrink = 1) => (
  <Box flexDirection="row" gap={CELL_GAP} flexShrink={flexShrink}>
    {cells.map(({ element }) => element)}
  </Box>
)
