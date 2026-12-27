/**
 * Knows which transactions the code that is running now is inside of.
 *
 * Being inside means to have started after the answer to BEGIN, and because of it. A query that
 * only runs at the same time as a transaction is not inside. For that, two things are followed:
 *
 * - what the running code creates (promises, timers, sockets) is inside of the same transactions;
 * - the answer to BEGIN goes up through the promises that wait for it, until the first real
 *   statement. This is how it gets from the driver to the function that the app wrote.
 *
 * AsyncLocalStorage only does the first, so it can't tell the second.
 */
import { createHook, executionAsyncResource } from 'node:async_hooks'
import { types } from 'node:util'
import { promiseHooks } from 'node:v8'
import { captureFrames } from './frames.ts'
import type { Frame } from './evidence.ts'

/** A transaction, as far as this file needs to know. */
export interface Scope {
  isOpen: boolean
  /** The app has not used it yet, so its BEGIN may still be on the way to who asked for it. */
  isNew: boolean
}

interface Flow {
  readonly scopes: readonly Scope[]
  /** The last code of the app that was seen here. */
  readonly frames: readonly Frame[]
  /** Connections are shared, so what comes from one doesn't tell who is waiting for it. */
  readonly isShared: boolean
}

let current: Flow | undefined
/** What was running before, for what runs inside of something else. */
const stack: [key: object, flow: Flow | undefined][] = []

/** The flow in which each thing was created. */
const created = new WeakMap<object, Flow>()
const parents = new WeakMap<object, object>()
/** The transactions that a promise brings to who waits for it. */
const brought = new WeakMap<object, readonly Scope[]>()

const isOpen = ({ isOpen }: Scope) => isOpen
const isNew = ({ isOpen, isNew }: Scope) => isOpen && isNew

/** Kept by the system for as long as the connection lasts, whoever uses it. */
const SHARED = /^(?:TCP|TLS|PIPE|HTTP|UDP|GETADDRINFO|QUERY|FSEVENT|SIGNAL|PROCESS|WORKER)/

/** The flow to give to what is created now. */
function inherit(isShared = false): Flow | undefined {
  if (!current) return undefined
  const scopes = current.scopes.every(isOpen) ? current.scopes : current.scopes.filter(isOpen)
  if (!scopes.length) return undefined
  const frames = captureFrames()
  return {
    scopes,
    frames: frames.length ? frames : current.frames,
    isShared: isShared || current.isShared,
  }
}

function enter(key: object, flow: Flow | undefined): void {
  stack.push([key, current])
  current = flow
}

function leave(key: object): void {
  // An error can jump over the end of what was running.
  const index = stack.findLastIndex(([other]) => other === key)
  if (index < 0) return
  current = stack[index]![1]
  stack.length = index
}

function withScopes(flow: Flow | undefined, scopes: readonly Scope[]): Flow {
  const known = flow?.scopes ?? []
  return {
    scopes: [...known, ...scopes.filter((scope) => !known.includes(scope))],
    frames: flow?.frames ?? [],
    isShared: false,
  }
}

export function followFlows(): void {
  promiseHooks.createHook({
    init(promise, parent) {
      if (parent) parents.set(promise, parent)
      const flow = inherit()
      if (flow) created.set(promise, flow)
    },
    before(promise) {
      const parent = parents.get(promise)
      // Otherwise a chain of promises that never ends would stay in memory.
      parents.delete(promise)
      const flow = created.get(promise)
      const scopes = (parent && brought.get(parent)?.filter(isNew)) ?? []
      enter(promise, scopes.length ? withScopes(flow, scopes) : flow)
    },
    after: leave,
    settled(promise) {
      if (!current || current.isShared) return
      const scopes = current.scopes.filter(isNew)
      if (scopes.length) brought.set(promise, scopes)
    },
  })
  createHook({
    init(_id, type, _trigger, resource) {
      if (type === 'PROMISE' || !current) return
      const flow = inherit(SHARED.test(type))
      if (flow) created.set(resource, flow)
    },
    before() {
      // Also the ones of another context, as in Jest, which are not made by our Promise.
      const resource = executionAsyncResource()
      if (!types.isPromise(resource)) enter(resource, created.get(resource))
    },
    after() {
      const resource = executionAsyncResource()
      if (!types.isPromise(resource)) leave(resource)
    },
  }).enable()
}

/** The open transactions around the running code, from the first to the last. */
export const scopesNow = (): Scope[] => current?.scopes.filter(isOpen) ?? []

/** The code of the app that is running, or the last one that led here. */
export function framesNow(): Frame[] {
  const frames = captureFrames()
  return frames.length ? frames : [...(current?.frames ?? [])]
}

/** Runs what happens when the answer to a BEGIN arrives. */
export const bringing = <Result>(scope: Scope, action: () => Result) =>
  runIn(withScopes(undefined, [scope]), action)

/** Runs something that has nothing to do with who created the connection. */
export const alone = <Result>(action: () => Result) => runIn(undefined, action)

/** Makes a function run, later, in the flow of now. */
export function bind<Args extends unknown[], Result>(
  action: (this: unknown, ...args: Args) => Result,
): (this: unknown, ...args: Args) => Result {
  const flow = inherit()
  return function (...args) {
    return runIn(flow, () => action.apply(this, args))
  }
}

function runIn<Result>(flow: Flow | undefined, action: () => Result): Result {
  const key = {}
  enter(key, flow)
  try {
    return action()
  } finally {
    leave(key)
  }
}
