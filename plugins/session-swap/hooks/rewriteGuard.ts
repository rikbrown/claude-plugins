import type { EngineInterface, PluginOptions } from 'claude-code'

export type RewriteTool = 'Write' | 'NotebookEdit'
export type GuardSettings = { maxBytes: number; directories: readonly string[] }

// plugin.json declares both options with their defaults.
export const guardSettings = ({ maxKilobytes, guardedDirectories }: PluginOptions): GuardSettings => ({
  maxBytes: Number(maxKilobytes) * 1024,
  directories: [guardedDirectories].flat().map(String),
})

const formatSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`

const refusal = (tool: RewriteTool, path: string, bytes: number) => {
  const fact = `${path} is ${formatSize(bytes)}, and each ${tool} stores the whole file in this session's transcript and memory.`
  const advice =
    tool === 'Write'
      ? "In your next call, change lines with Edit, which stores only the change, or append with `cat >> <file> <<'EOF'` in the shell."
      : 'In your next call, change the cell with a short script in the shell.'
  return `${fact} ${advice} For a new subject, start a new file.`
}

async function expandHome($: EngineInterface, path: string) {
  if (path !== '~' && !path.startsWith('~/')) return path
  const home = await $.env.get('HOME')
  return home === undefined ? path : home + path.slice(1)
}

async function resolvePath($: EngineInterface, path: string) {
  return $.fs.stat(await expandHome($, path), { resolve: true }).catch(() => undefined)
}

const isBelow = (path: string, directory: string) =>
  path.startsWith(directory.endsWith('/') ? directory : `${directory}/`)

// A missing file, and a path that does not resolve, give no refusal.
export async function refuseRewrite(
  $: EngineInterface,
  tool: RewriteTool,
  path: string,
  { maxBytes, directories }: GuardSettings,
) {
  const target = await resolvePath($, path)
  if (target?.kind !== 'file' || target.realPath === undefined || target.size <= maxBytes) return undefined
  const { realPath, size } = target
  for (const directory of directories) {
    const root = (await resolvePath($, directory))?.realPath
    if (root !== undefined && isBelow(realPath, root)) return refusal(tool, path, size)
  }
  return undefined
}
