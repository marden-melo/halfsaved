/** Watches the connections to PostgreSQL of this thread, and writes down what is found. */
import { renameSync, writeFileSync } from 'node:fs'
import Module from 'node:module'
import { Socket } from 'node:net'
import { join } from 'node:path'
// The app can put a fake one in the place of the global.
import { setTimeout } from 'node:timers'
import { threadId } from 'node:worker_threads'
import { takeAsker, watchAskers, type Asker } from './asked.ts'
import { Connection, type Live } from './connection.ts'
import { DIR_VARIABLE, type Notes, type Stray } from './evidence.ts'
import { alone, bind, bringing, followFlows, framesNow, scopesNow } from './flow.ts'
import { readOpening } from './protocol.ts'

/** The least time between two saves. Test runners kill their processes right after the last test. */
const SAVE_MS = 5

const connections = new WeakMap<Socket, Connection | 'negotiating' | 'other'>()
const lives: Live[] = []
const notes = { connections: 0, transactions: 0 }
let file: string
let isWaitingToSave = false
let savedAt = 0

export function watch(): void {
  file = join(process.env[DIR_VARIABLE]!, `${process.pid}-${threadId}.json`)
  followFlows()
  watchAskers()
  watchSockets()
  watchPools()
  save()
  process.on('exit', () => quietly(save))
}

function watchSockets(): void {
  const prototype = Socket.prototype as unknown as Record<string, Method>
  replace(prototype, 'write', (original, socket: Socket, args) => {
    quietly(() => {
      const connection = connectionOf(socket, args[0])
      if (connection) connection.write(toBuffer(args[0])!)
    })
    return Reflect.apply(original, socket, args) as unknown
  })
  replace(prototype, 'push', (original, socket: Socket, args) => {
    const connection = connections.get(socket)
    const chunk = typeof connection === 'object' && toBuffer(args[0])
    if (!chunk) return Reflect.apply(original, socket, args) as unknown
    return receive(connection, chunk, () => Reflect.apply(original, socket, args) as unknown)
  })
}

/** Reads an answer, and then gives it to the driver as what it is. */
function receive<Result>(connection: Connection, chunk: Buffer, deliver: () => Result): Result {
  const { live: before, isUsed } = connection
  quietly(() => connection.read(chunk))
  const { live } = connection
  // A new connection is opened by who needs it, and the query goes as soon as it is ready.
  if (!isUsed && !live) return deliver()
  // The code that waits for BEGIN is inside from now on.
  return live?.isNew && (live !== before || before.isNew) ? bringing(live, deliver) : alone(deliver)
}

function connectionOf(socket: Socket, data: unknown): Connection | undefined {
  const known = connections.get(socket)
  if (typeof known === 'object') return known
  if (known === 'other') return undefined
  const chunk = toBuffer(data)
  const opening = chunk ? readOpening(chunk) : 'other'
  if (opening !== 'postgres') {
    connections.set(socket, opening)
    return undefined
  }
  const connection = new Connection({
    askerOf: isBatching(socket) ? askerInBatch : askerNow,
    started(live) {
      notes.transactions++
      lives.push(live)
      saveSoon()
    },
    changed: saveSoon,
  })
  connections.set(socket, connection)
  notes.connections++
  watchBuffer(socket, connection)
  socket.once('close', () => quietly(() => connection.close()))
  saveSoon()
  // The first message has no type, and nothing in it is of use.
  return undefined
}

/** With the `onread` option, the answers don't pass through the stream. */
function watchBuffer(socket: Socket, connection: Connection): void {
  const name = Object.getOwnPropertySymbols(socket).find(
    ({ description }) => description === 'kBufferCb',
  )
  if (!name) return
  const holder = socket as unknown as Record<symbol, unknown>
  const original = holder[name]
  if (typeof original !== 'function') return
  holder[name] = function (this: unknown, size: number, buffer: Uint8Array) {
    const deliver = () => Reflect.apply(original, this, [size, buffer]) as unknown
    return size > 0 ? receive(connection, toBuffer(buffer)!.subarray(0, size), deliver) : deliver()
  }
}

/** Only version 4 of `postgres` writes this in its sockets. */
const isBatching = (socket: Socket) => typeof (socket as { shared?: unknown }).shared === 'boolean'

const askerInBatch = (sql: string): Asker => takeAsker(sql) ?? { scopes: [], frames: [] }

const askerNow = (): Asker => ({ scopes: scopesNow(), frames: framesNow() })

const toBuffer = (data: unknown) =>
  data instanceof Uint8Array
    ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    : undefined

/**
 * The pool of `pg` gives a connection to who is waiting from inside the code that gave it back.
 * Also, who waits for one while its own transaction holds another can wait forever.
 */
function watchPools(): void {
  const seen = new WeakSet<object>()
  const loader = Module as unknown as Record<string, Method>
  replace(loader, '_load', (original, self, args) => {
    const loaded = Reflect.apply(original, self, args) as unknown
    if (args[0] === 'pg-pool' && typeof loaded === 'function' && !seen.has(loaded)) {
      seen.add(loaded)
      quietly(() => watchPool(loaded.prototype as Record<string, Method>))
    }
    return loaded
  })
}

function watchPool(prototype: Record<string, Method>): void {
  replace(prototype, 'connect', (original, pool, args) => {
    const [callback] = args
    const settle = waitForConnection()
    if (typeof callback === 'function') {
      const later = bind(callback as Method)
      return Reflect.apply(original, pool, [
        function (this: unknown, ...results: unknown[]) {
          settle()
          return later.apply(this, results as never[])
        },
      ]) as unknown
    }
    const result = Reflect.apply(original, pool, args) as unknown
    if (result instanceof Promise) result.then(settle, settle)
    return result
  })
}

/** Writes down the wait for a second connection, and returns what takes it away. */
function waitForConnection(): () => void {
  const live = scopesNow().at(-1) as Live | undefined
  if (!live) return () => {}
  const stray: Stray = {
    verb: 'connect',
    table: null,
    kind: 'read',
    frames: framesNow(),
    at: Date.now(),
    state: 'queued',
  }
  live.strays.push(stray)
  saveSoon()
  return () => {
    const index = live.strays.indexOf(stray)
    if (index >= 0) live.strays.splice(index, 1)
    saveSoon()
  }
}

type Method = (...args: never[]) => unknown

/** Puts another function in the place of one, with the same name and length. */
function replace<Self>(
  holder: Record<string, Method>,
  name: string,
  action: (original: Method, self: Self, args: unknown[]) => unknown,
): void {
  const own = Object.getOwnPropertyDescriptor(holder, name)
  Object.defineProperty(holder, name, {
    configurable: true,
    enumerable: own?.enumerable ?? false,
    writable: true,
    value: new Proxy(holder[name]!, {
      apply: (original, self, args) => action(original, self as Self, args),
    }),
  })
}

function save(): void {
  const found = lives
    .filter(({ strays, end }) => strays.length || end === 'refused')
    .map(({ frames, end, error, strays }) => ({ frames, end, strays, ...(error && { error }) }))
  const content: Notes = { pid: process.pid, node: process.versions.node, ...notes, found }
  writeFileSync(`${file}.tmp`, JSON.stringify(content), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
  savedAt = performance.now()
  // What ended well does not have to stay in memory.
  for (let index = lives.length - 1; index >= 0; index--) {
    const { isOpen, strays, end } = lives[index]!
    if (!isOpen && !strays.length && end !== 'refused') lives.splice(index, 1)
  }
}

/** A process can be killed at any time, so it does not wait for the end. */
function saveSoon(): void {
  if (isWaitingToSave) return
  if (performance.now() - savedAt > SAVE_MS) return quietly(save)
  isWaitingToSave = true
  alone(() =>
    setTimeout(() => {
      isWaitingToSave = false
      quietly(save)
    }, SAVE_MS).unref(),
  )
}

/** The app matters more than the report. */
function quietly(action: () => void): void {
  try {
    action()
  } catch {
    // What could not be understood is left out.
  }
}
