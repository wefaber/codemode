import type {
  QuickJSContext,
  QuickJSHandle,
  QuickJSRuntime,
  QuickJSWASMModule,
} from 'quickjs-emscripten'
import { hostCode } from './errors.ts'
import { DEFAULT_LIMITS, type Limits } from './limits.ts'
import type {
  HostApi,
  HostFn,
  RunOptions,
  RunResult,
  SandboxErrorCode,
} from './sandbox.ts'

/**
 * The QuickJS runner both sandbox adapters share (SPEC §5): the agent's code runs in QuickJS compiled to wasm —
 * no network, no filesystem, no `Bun`, no `require`. The only way out is `host`, an object of async functions the
 * caller provides. Each adapter owns how the WASM module itself loads (a Worker elsewhere, a vendored module on
 * Workers); this file owns everything after that.
 *
 * QuickJS polls the interrupt handler every N bytecode ops and does not meter big string builtins well
 * (`"x".repeat(1e6)` in a loop ran 12 s past a 2 s deadline, measured in the mychecklist spike). The hard deadline
 * is the caller's (`terminate()` where a Worker exists); the interrupt handler and the pump loop are the soft one.
 *
 * This module is NOT re-exported from the index: it is adapter machinery behind the `./quickjs-runner` subpath,
 * imported only by the sandbox adapters. Its quickjs-emscripten import is type-only, so importing this file does
 * not pull the engine into a bundle that does not pass a module in.
 */

class LimitError extends Error {
  code: SandboxErrorCode
  constructor(code: SandboxErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** Evaluates JSON text inside the VM without going through the JS parser (`__proto__` is not object syntax). */
function parseJson(vm: QuickJSContext, json: string) {
  return vm.evalCode(`JSON.parse(${JSON.stringify(json)})`)
}

/** JSON text of a handle, or `null` text when the value has none (`undefined`, functions). */
function dumpJson(vm: QuickJSContext, handle: QuickJSHandle): string {
  const stringify = vm.getProp(vm.global, 'JSON')
  try {
    const fn = vm.getProp(stringify, 'stringify')
    try {
      const out = vm.callFunction(fn, stringify, handle)
      if (out.error) {
        const err = vm.dump(out.error)
        out.error.dispose()
        throw new Error(String(err?.message ?? err))
      }
      const type = vm.typeof(out.value)
      const text = type === 'string' ? vm.getString(out.value) : 'null'
      out.value.dispose()
      return text
    } finally {
      fn.dispose()
    }
  } finally {
    stringify.dispose()
  }
}

type Deferred = ReturnType<QuickJSContext['newPromise']>
type Owned = { alive: boolean; dispose(): void }

type RunState = {
  vm: QuickJSContext
  runtime: QuickJSRuntime
  limits: Limits
  started: number
  deadline: number
  logs: string[]
  calls: number
  failure: LimitError | undefined
  pending: Set<Promise<unknown>>
  owned: Owned[]
  closed: boolean
  /** Codes of host calls that failed, by the message the code saw (see `rejectedCode`). */
  hostCodes: Map<string, SandboxErrorCode>
}

const msOf = (state: RunState) => Math.round(performance.now() - state.started)

function fail(
  state: RunState,
  code: SandboxErrorCode,
  message: string,
): RunResult {
  return {
    ok: false,
    error: { code, message },
    logs: state.logs,
    calls: state.calls,
    ms: msOf(state),
  }
}

/** `console.log` -> logs (bounded). */
function installConsole(state: RunState) {
  const { vm } = state
  const consoleObj = vm.newObject()
  const log = vm.newFunction('log', (...args: QuickJSHandle[]) => {
    if (state.logs.length >= state.limits.maxConsoleLines) return
    state.logs.push(
      args
        .map((a) => {
          const v = vm.dump(a)
          return typeof v === 'string' ? v : JSON.stringify(v)
        })
        .join(' '),
    )
  })
  vm.setProp(consoleObj, 'log', log)
  vm.setProp(vm.global, 'console', consoleObj)
  log.dispose()
  consoleObj.dispose()
}

/**
 * Rejects the deferred with a real `Error` (with `message` and, for a host failure, `code`), not bare text:
 * it is what the agent's code expects to catch.
 */
function rejectWith(
  state: RunState,
  deferred: Deferred,
  message: string,
  code?: SandboxErrorCode,
) {
  const { vm } = state
  const error = vm.newError(message)
  if (code) {
    const text = vm.newString(code)
    vm.setProp(error, 'code', text)
    text.dispose()
    state.hostCodes.set(message, code)
  }
  deferred.reject(error)
  error.dispose()
}

function resolveWork(state: RunState, deferred: Deferred, value: unknown) {
  if (state.closed) return
  const handle = parseJson(state.vm, JSON.stringify(value ?? null))
  if (handle.error) {
    handle.error.dispose()
    rejectWith(state, deferred, 'Host returned a bad value')
    return
  }
  deferred.resolve(handle.value)
  handle.value.dispose()
}

function rejectWork(state: RunState, deferred: Deferred, err: unknown) {
  if (state.closed) return
  const message = err instanceof Error ? err.message : String(err)
  rejectWith(state, deferred, message, hostCode(err))
}

/** What the VM sees for one host function: call budget first, then the async bridge to the real function. */
function bridge(
  state: RunState,
  entry: HostFn,
): (...argHandles: QuickJSHandle[]) => QuickJSHandle {
  return (...argHandles: QuickJSHandle[]) => {
    state.calls += 1
    if (state.calls > state.limits.maxCalls) {
      state.failure ??= new LimitError(
        'TOO_MANY_CALLS',
        `More than ${state.limits.maxCalls} host calls`,
      )
      throw new Error(state.failure.message)
    }
    const args = argHandles.map((h) => state.vm.dump(h))
    const deferred = state.vm.newPromise()
    state.owned.push(deferred)
    const work = entry(...args)
      .then((value) => resolveWork(state, deferred, value))
      .catch((err: unknown) => rejectWork(state, deferred, err))
      .finally(() => {
        state.pending.delete(work)
        if (!state.closed) state.runtime.executePendingJobs()
      })
    state.pending.add(work)
    return deferred.handle
  }
}

function installInto(state: RunState, target: QuickJSHandle, api: HostApi) {
  for (const [name, entry] of Object.entries(api)) {
    if (typeof entry === 'function') {
      const fn = state.vm.newFunction(name, bridge(state, entry))
      state.vm.setProp(target, name, fn)
      fn.dispose()
    } else {
      const child = state.vm.newObject()
      installInto(state, child, entry)
      state.vm.setProp(target, name, child)
      child.dispose()
    }
  }
}

function installHost(state: RunState, host: HostApi, name: string) {
  const hostObj = state.vm.newObject()
  installInto(state, hostObj, host)
  state.vm.setProp(state.vm.global, name, hostObj)
  hostObj.dispose()
}

/** The JSON globals of `options.data`; a value that cannot enter the VM fails the run before any code runs. */
function loadData(
  state: RunState,
  data: Record<string, unknown>,
): RunResult | null {
  for (const [name, value] of Object.entries(data)) {
    const parsed = parseJson(state.vm, JSON.stringify(value ?? null))
    if (parsed.error) {
      parsed.error.dispose()
      return fail(state, 'CODE_ERROR', `Could not load ${name}`)
    }
    state.vm.setProp(state.vm.global, name, parsed.value)
    parsed.value.dispose()
  }
  return null
}

const IDENT = /^[A-Za-z_$][\w$]*$/
const PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/

function loadAliases(
  state: RunState,
  aliases: Record<string, string>,
): RunResult | null {
  for (const [alias, path] of Object.entries(aliases)) {
    if (!IDENT.test(alias) || !PATH.test(path))
      return fail(state, 'CODE_ERROR', `Invalid alias ${alias}`)
    const done = state.vm.evalCode(`globalThis.${alias} = ${path}`)
    if (done.error) {
      done.error.dispose()
      return fail(state, 'CODE_ERROR', `Invalid alias ${alias}`)
    }
    done.value.dispose()
  }
  return null
}

type Evaluated = { promise: QuickJSHandle } | { result: RunResult }

/** The agent's code as the body of an async function, evaluated; its promise is what the pump drives. */
function evaluate(state: RunState, code: string): Evaluated {
  const wrapped = `(async () => {\n${code}\n})()`
  const evaluated = state.vm.evalCode(wrapped, 'agent.js')
  if (evaluated.error) {
    const err = state.vm.dump(evaluated.error)
    evaluated.error.dispose()
    return { result: fail(state, 'CODE_ERROR', String(err?.message ?? err)) }
  }
  return { promise: evaluated.value }
}

/** `getPromiseState` hands back a live handle once settled, so the polling check must release it. */
function isPending(state: RunState, promise: QuickJSHandle): boolean {
  const probe = state.vm.getPromiseState(promise)
  if (probe.type === 'fulfilled') probe.value.dispose()
  else if (probe.type === 'rejected') probe.error.dispose()
  return probe.type === 'pending'
}

/** Pumps jobs and host calls until the promise settles, a limit trips, or the deadline passes. */
async function pump(
  state: RunState,
  promise: QuickJSHandle,
): Promise<RunResult | null> {
  while (isPending(state, promise)) {
    if (state.failure) break
    if (performance.now() > state.deadline) {
      state.failure = new LimitError(
        'TIMEOUT',
        `Run exceeded ${state.limits.timeoutMs} ms`,
      )
      break
    }
    const jobs = state.runtime.executePendingJobs()
    if (jobs.error) {
      const err = state.vm.dump(jobs.error)
      jobs.error.dispose()
      return fail(state, 'CODE_ERROR', String(err?.message ?? err))
    }
    if (state.pending.size > 0) {
      await Promise.race([
        Promise.race(state.pending),
        new Promise((r) =>
          setTimeout(r, Math.max(1, state.deadline - performance.now())),
        ),
      ])
    } else if (jobs.value === 0) {
      break
    }
  }
  return null
}

function pendingResult(state: RunState): RunResult {
  const over = performance.now() > state.deadline
  const code: SandboxErrorCode = over ? 'TIMEOUT' : 'CODE_ERROR'
  const message = over
    ? `Run exceeded ${state.limits.timeoutMs} ms`
    : 'The code never finished'
  return fail(state, code, message)
}

/**
 * The code of an uncaught host failure is the run's code; anything else the code threw is a CODE_ERROR.
 * Only codes recorded when the host call actually failed are trusted: an agent that builds
 * `{ code: 'FORBIDDEN' }` itself must not be able to pass for a host failure.
 */
function rejectedCode(
  state: RunState,
  error: QuickJSHandle,
  err: unknown,
  message: string,
): SandboxErrorCode {
  const claimed = state.hostCodes.get(message)
  if (!claimed || typeof err !== 'object' || err === null) return 'CODE_ERROR'
  const prop = state.vm.getProp(error, 'code')
  const matches =
    state.vm.typeof(prop) === 'string' && state.vm.getString(prop) === claimed
  prop.dispose()
  return matches ? claimed : 'CODE_ERROR'
}

function settle(state: RunState, promise: QuickJSHandle): RunResult {
  if (state.failure)
    return fail(state, state.failure.code, state.failure.message)
  const settled = state.vm.getPromiseState(promise)
  if (settled.type === 'pending') return pendingResult(state)
  if (settled.type === 'rejected') {
    const err = state.vm.dump(settled.error)
    const message = String(err?.message ?? err)
    const code = rejectedCode(state, settled.error, err, message)
    settled.error.dispose()
    return fail(state, code, message)
  }
  const text = dumpJson(state.vm, settled.value)
  settled.value.dispose()
  const truncated = text.length > state.limits.maxResultChars
  return {
    ok: true,
    result: truncated ? text.slice(0, state.limits.maxResultChars) : text,
    truncated,
    logs: state.logs,
    calls: state.calls,
    ms: msOf(state),
  }
}

/**
 * What an adapter hands the runner: how its WASM module loads, once. Everything after the load is shared.
 */
export function quickJsSandbox(
  load: () => Promise<QuickJSWASMModule>,
): (
  code: string,
  host: HostApi,
  limits?: Limits,
  options?: RunOptions,
) => Promise<RunResult> {
  return async (code, host, limits = DEFAULT_LIMITS, options = {}) =>
    runInQuickJs(await load(), code, host, limits, options)
}

/**
 * Runs `code` as the body of an async function in a fresh runtime from `QuickJS`. The host API is exposed as a
 * global (`host` unless `options.name` says otherwise) next to `console.log` and the JSON globals of
 * `options.data`. The code returns its result with `return`.
 */
export async function runInQuickJs(
  QuickJS: QuickJSWASMModule,
  code: string,
  host: HostApi,
  limits: Limits,
  options: RunOptions = {},
): Promise<RunResult> {
  const started = performance.now()
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(limits.memoryBytes)
  runtime.setMaxStackSize(limits.stackBytes)
  const deadline = started + limits.timeoutMs
  runtime.setInterruptHandler(() => performance.now() > deadline)
  const vm = runtime.newContext()
  const state: RunState = {
    vm,
    runtime,
    limits,
    started,
    deadline,
    logs: [],
    calls: 0,
    failure: undefined,
    // Every handle the run creates; QuickJS aborts on dispose if any is still alive.
    pending: new Set(),
    owned: [],
    closed: false,
    hostCodes: new Map(),
  }

  try {
    installConsole(state)
    installHost(state, host, options.name ?? 'host')
    const dataFail = loadData(state, options.data ?? {})
    if (dataFail) return dataFail
    const aliasFail = loadAliases(state, options.aliases ?? {})
    if (aliasFail) return aliasFail
    const evaluated = evaluate(state, code)
    if ('result' in evaluated) return evaluated.result
    state.owned.push(evaluated.promise)
    const pumped = await pump(state, evaluated.promise)
    if (pumped) return pumped
    return settle(state, evaluated.promise)
  } finally {
    state.closed = true
    for (const handle of state.owned) if (handle.alive) handle.dispose()
    vm.dispose()
    runtime.dispose()
  }
}
