import { Conveyor } from "./conveyor"
import { Signal } from "./signal"

// ============ 错误 ============

export class StateMachineError extends Error {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = 'StateMachineError'
  }
}

export class StateEffectError extends Error {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = 'StateEffectError'
  }
}

// ============ StateMachine ============

export type Transition<V> = readonly [from: V, to: readonly V[]]

export type StateMachineConfig<V> = Readonly<{
  states: readonly V[]
  initial?: V
  transitions?: readonly Transition<V>[]
  terminal?: readonly V[]
  equals?: (a: V, b: V) => boolean
}>

export type StateMachine<V> = Readonly<{
  current(): V
  states(): readonly V[]
  equals(a: V, b: V): boolean
  isTerminal(state?: V): boolean
  canChange(new_state: V): boolean
  change(new_state: V): void
  withLock<T>(fn: () => T): T
  onDispose(fn: () => void): () => void
  dispose(): void
  isDisposed(): boolean
}>

export function StateMachine<const V>(
  config: StateMachineConfig<V> | readonly V[],
): StateMachine<V> {
  const opts: StateMachineConfig<V> = Array.isArray(config)
    ? { states: config as readonly V[] }
    : (config as StateMachineConfig<V>)

  const {
    states,
    transitions,
    terminal = [],
    equals = Object.is,
  } = opts

  if (states.length === 0) {
    throw new StateMachineError('StateMachine requires at least one state')
  }

  const initial = opts.initial ?? states[0]
  if (!states.some((s) => equals(s, initial))) {
    throw new StateMachineError('initial state must be included in `states`', {
      cause: { initial },
    })
  }

  let current_state: V = initial
  let disposed = false
  let lock_count = 0
  const dispose_handlers = new Set<() => void>()

  function isTerminal(state: V = current_state): boolean {
    return terminal.some((t) => equals(t, state))
  }

  function canChange(new_state: V): boolean {
    if (disposed) return false
    if (!states.some((s) => equals(s, new_state))) return false
    if (isTerminal()) return false
    if (transitions) {
      const entry = transitions.find(([from]) => equals(from, current_state))
      if (!entry) return false
      return entry[1].some((to) => equals(to, new_state))
    }
    return true
  }

  function change(new_state: V): void {
    if (disposed) {
      throw new StateMachineError('StateMachine is disposed')
    }
    if (lock_count > 0) {
      throw new StateMachineError(
        'cannot call change() while a locked callback is running',
      )
    }
    if (!canChange(new_state)) {
      throw new StateMachineError('cannot change to unknown or disallowed state', {
        cause: { from: current_state, to: new_state },
      })
    }
    current_state = new_state
  }

  function withLock<T>(fn: () => T): T {
    lock_count += 1
    try {
      return fn()
    } finally {
      lock_count -= 1
    }
  }

  function onDispose(fn: () => void): () => void {
    if (disposed) {
      try { fn() } catch (err) { console.warn('[StateMachine] onDispose after dispose threw', err) }
      return () => {}
    }
    dispose_handlers.add(fn)
    return () => { dispose_handlers.delete(fn) }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    const handlers = [...dispose_handlers]
    dispose_handlers.clear()
    for (const fn of handlers) {
      try {
        fn()
      } catch (err) {
        console.warn('[StateMachine] dispose handler threw', err)
      }
    }
  }

  return Object.freeze({
    current: () => current_state,
    states: () => states,
    equals,
    isTerminal,
    canChange,
    change,
    withLock,
    onDispose,
    dispose,
    isDisposed: () => disposed,
  })
}

// ============ StateEffect ============

export type StateEffectPhase = 'cleanup' | 'effect'

export type StateEffectOptions<V> = Readonly<{
  /** 构造时是否立即对初始状态执行一次 effect（from 为 undefined） */
  runInitialEffect?: boolean
  /** cleanup / effect 抛错时的观测出口；默认 console.warn */
  onError?: (error: unknown, phase: StateEffectPhase, state: V) => void
}>

export type StateEffectHandle<V> = {
  (new_state: V): boolean
  dispose(): void
  currentCleanup(): (() => void) | undefined
  isDisposed(): boolean
}

const defaultOnError = (error: unknown, phase: StateEffectPhase, state: unknown) => {
  console.warn(`[StateEffect] ${phase} threw (state=${String(state)})`, error)
}

export function StateEffect<V>(
  sm: StateMachine<V>,
  effectCallback: (to: V, from: V | undefined) => undefined | (() => void),
  options: StateEffectOptions<V> = {},
): StateEffectHandle<V> {
  const { runInitialEffect = false, onError = defaultOnError } = options

  let prev_cleanup: (() => void) | undefined
  let disposed = false

  function runCleanup() {
    if (prev_cleanup === undefined) return
    const cleanup = prev_cleanup
    // 先置空：即使 cleanup 或后续 effect 抛错，也不会重复执行同一个 cleanup
    prev_cleanup = undefined
    sm.withLock(() => {
      try {
        cleanup()
      } catch (err) {
        onError(err, 'cleanup', sm.current())
      }
    })
  }

  function runEffect(to: V, from: V | undefined) {
    sm.withLock(() => {
      try {
        prev_cleanup = effectCallback(to, from)
      } catch (err) {
        prev_cleanup = undefined
        onError(err, 'effect', to)
      }
    })
  }

  const unsubscribeDispose = sm.onDispose(() => {
    if (!disposed) {
      disposed = true
      runCleanup()
    }
  })

  if (runInitialEffect) {
    runEffect(sm.current(), undefined)
  }

  function mutate(new_state: V): boolean {
    const current = sm.current()
    if (disposed) {
      throw new StateEffectError('StateEffect is disposed')
    } else {
      if (sm.equals(current, new_state)) {
        return false
      } else if (!sm.canChange(new_state)) {
        throw new StateMachineError('cannot change to unknown or disallowed state', {
          cause: { from: current, to: new_state },
        })
      } else {
        runCleanup()

        sm.change(new_state)

        runEffect(new_state, current)

        return true
      }
    }
  }

  const handle = mutate as StateEffectHandle<V>
  handle.dispose = () => {
    if (!disposed) {
      disposed = true
      unsubscribeDispose()
      runCleanup()
    }
  }
  handle.currentCleanup = () => prev_cleanup
  handle.isDisposed = () => disposed
  return handle
}

const s = StateMachine(['a', 'b', 'c'])

const changeCon = Conveyor(async (state, { abort_signal }) => {
  const controller = new AbortController()
  const cancelSignalWatcher = Signal.once(abort_signal, controller.abort)
  await fetch(`http://example.com/changeState/${state}`, { signal: controller.signal })
  cancelSignalWatcher()
})

const mutate = StateEffect(s, (to, from) => {
  const send_promise = changeCon.send(to)
  return () => {
    const id = Conveyor.getTaskIDByPromise(send_promise)
    if (id) {
      changeCon.retireOne(id)
    }
  }
})

mutate('a')

// mutate(State(10))

// b.change(State(10))

// const s = State(10)

// s.mutate(27)

// const b = WithEffect(State(10), () => {
// })

// export function MutateEffect<S, T extends S>(
//   state: State<S>,
//   to_state: State<T>,
//   effectCallback: () => void
// ) {
//   return () => {
//     const current = state.valueOf()
//     if (to_state !== current) {
//       const new_state = to_state
//       effectCallback()
//     }
//   }
// }

// function OneWayMutateEffect<S, F extends S, T extends S>(
//   state: State<S>,
//   from_state: F,
//   to_state: T,
//   effectCallback: () => void
// ) {
//   const mutateEffect = MutateEffect(state, to_state, effectCallback)
//   return () => {
//     if ((from_state !== state.get()) && (to_state !== state.get())) {
//       throw new Error('不是 from_state')
//     } else {
//       mutateEffect()
//     }
//   }
// }

// const b = State(2)

// const mutateTo30From2 = MutateEffect(b, 2, 30, () => {
// })






// function stateEqual<S, const V extends S>(
//   val: V,
//   state: State<S>
// ): state is Omit<State<S>, 'get'> & { get(): V } {
//   return state.get() === val;
// }
