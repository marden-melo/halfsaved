import { findSourceMap } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Frame } from './evidence.ts'
import { isLibrary, original } from './places.ts'
import { sourceReader } from './source-maps.ts'

/** Enough to cross the layers of an ORM and of the framework around the app. */
const DEPTH = 60
/** The function that ran the query, and who called it. */
const MOST_FRAMES = 4

const own = new URL('.', import.meta.url)
const ownFiles = [own.href, fileURLToPath(own)]
const isOwn = (file: string) => ownFiles.some((folder) => file.startsWith(folder))

/** What a bundler wrote has the libraries and the app in the same file. */
const read = sourceReader()

/** Reading a source map is slow, and the same places come again and again. */
const known = new Map<string, Frame>()

/** Where the app is now, from the innermost call outwards, without the libraries. */
export function captureFrames(): Frame[] {
  const frames: Frame[] = []
  for (const site of captureSites()) {
    const file = site.getFileName() ?? site.getScriptNameOrSourceURL()
    const line = site.getLineNumber()
    if (!file || !line || file.startsWith('node:') || isLibrary(file) || isOwn(file)) continue
    const frame = inSource({ file, line, column: site.getColumnNumber() ?? 1 }, site)
    // Bundled code only shows that it is of a library after its source map is read.
    if (isLibrary(frame.file)) continue
    frames.push(frame)
    if (frames.length === MOST_FRAMES) break
  }
  return frames
}

/** Tools such as tsx compile in memory, and only this process knows their source maps. */
function inSource(frame: Frame, site: NodeJS.CallSite): Frame {
  const key = `${frame.file}:${frame.line}:${frame.column}`
  const seen = known.get(key)
  if (seen) return seen
  const result = original(frame, findSourceMap(frame.file)) ?? translate(frame, site) ?? read(frame)
  known.set(key, result)
  return result
}

/** Jest and Vitest keep the source maps to themselves, and only use them to write a stack. */
function translate(frame: Frame, site: NodeJS.CallSite): Frame | undefined {
  const { prepareStackTrace } = Error
  if (typeof prepareStackTrace !== 'function') return undefined
  try {
    const text = String(prepareStackTrace(new Error('a'), [site]))
    const [, file, line, column] =
      /(?:\(|\bat (?:async )?)([^()\n]+):(\d+):(\d+)\)?\s*$/.exec(text) ?? []
    // It has the same place when there is no source map there either.
    if (!file || (Number(line) === frame.line && Number(column) === frame.column)) return undefined
    return { file, line: Number(line), column: Number(column) }
  } catch {
    return undefined
  }
}

function captureSites(): NodeJS.CallSite[] {
  // The app, or a library that reads source maps, may have its own way of preparing a stack.
  const { stackTraceLimit } = Error
  const prepare = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  try {
    Error.stackTraceLimit = DEPTH
    Error.prepareStackTrace = (_, sites) => sites
    const { stack } = new Error() as { stack?: unknown }
    return Array.isArray(stack) ? (stack as NodeJS.CallSite[]) : []
  } catch {
    return []
  } finally {
    try {
      Error.stackTraceLimit = stackTraceLimit
      if (prepare) Object.defineProperty(Error, 'prepareStackTrace', prepare)
      else Reflect.deleteProperty(Error, 'prepareStackTrace')
    } catch {
      // Some apps freeze the globals, and then nothing was changed.
    }
  }
}
