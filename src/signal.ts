import { ReentrancyGuard, removeByItem } from './internal/utils'
import { Reference } from './reference'
import { Wait } from './wait'

export type Handler<P> = (payload: P) => void
export type Handlers<P> = Handler<P>[]

export type TriggerResult =
  | { scene: 'done' }
  | { scene: 'has_error', errors: unknown[] }

export class SignalReentrancyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SignalReentrancyError'
  }
}

export class SignalDuplicateHandlerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SignalDuplicateHandlerError'
  }
}

export type Signal<P = void> = Readonly<{
  trigger: [P] extends [void] ? () => TriggerResult : (payload: P) => TriggerResult
  triggerWithFailfast: [P] extends [void] ? () => TriggerResult : (payload: P) => TriggerResult
  receive(fn: (payload: P) => void): () => void
  cancelReceive(fn: (payload: P) => void): void
  isEmpty(): boolean
}>

type TriggerMode = 'all' | 'failfast'

export function Signal(): Signal
export function Signal<P>(): Signal<P>
export function Signal<P>(): Signal<P> {
  const [getHandlers, setHandlers] = Reference.tuple<Handlers<P>>([])

  const cancelReceive = (fn: Handler<P>) => (
    setHandlers( removeByItem(getHandlers(), fn) )
  )

  // trigger / triggerWithFailfast 共享同一个重入状态：在监听器内再次触发
  // 同一个 Signal 会被拦截，避免无限递归。
  const dispatch = ReentrancyGuard(
    () => new SignalReentrancyError('Signal.trigger cannot be called reentrantly'),
    (mode: TriggerMode, payload: P): TriggerResult => {
      const handlers = getHandlers()
      const errors: unknown[] = []

      for (const handler of handlers) {
        try {
          handler(payload)
        } catch (error) {
          if (mode === 'failfast') {
            return { scene: 'has_error', errors: [error] }
          } else {
            errors.push(error)
          }
        }
      }

      if (errors.length === 0) {
        return { scene: 'done' }
      } else {
        return { scene: 'has_error', errors }
      }
    },
  )

  return {
    isEmpty: () => getHandlers().length === 0,
    trigger: ((payload: P) => dispatch('all', payload)) as Signal<P>['trigger'],
    triggerWithFailfast: ((payload: P) => dispatch('failfast', payload)) as Signal<P>['triggerWithFailfast'],
    cancelReceive,
    receive(fn) {
      if (getHandlers().includes(fn)) {
        throw new SignalDuplicateHandlerError('Signal.receive handler already registered')
      } else {
        setHandlers(getHandlers().concat(fn))
        return () => cancelReceive(fn)
      }
    },
  }
}

Signal.once = <P>(sig: Signal<P>, fn: Handler<P>) => {
  const cancel = sig.receive((p) => {
    cancel()
    fn(p)
  })
  return cancel
}

Signal.wait = <P>(sig: Signal<P>) => {
  const [ waiting, done ] = Wait<P>()
  Signal.once(sig, done)
  return waiting
}
