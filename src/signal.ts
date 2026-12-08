import { ReentrancyGuard, removeByItem } from './internal/utils'
import { Reference } from './reference'
import { Wait } from './wait'

/**
 * Signal 监听函数。
 *
 * @stability stable
 */
export type Handler<P> = (payload: P) => void
/**
 * Signal 监听函数数组。
 *
 * @stability stable
 */
export type Handlers<P> = Handler<P>[]

/**
 * Signal 触发结果。
 *
 * @stability stable
 */
export type TriggerResult =
  | { scene: 'done' }
  | { scene: 'has_error', errors: unknown[] }

/**
 * SignalError 的错误场景。
 *
 * @stability stable
 */
export type SignalErrorScene =
  | 'reentrancy'
  | 'duplicate_handler'

/**
 * Signal 使用错误：同步重入或重复注册监听器。
 *
 * @stability stable
 */
export class SignalError extends Error {
  name: 'SignalError'
  scene: SignalErrorScene
  constructor(opts: { scene: SignalErrorScene, message: string, cause?: unknown }) {
    super(opts.message, { cause: opts.cause })
    this.name = 'SignalError'
    this.scene = opts.scene
  }
}

/**
 * 发布 / 订阅 Signal 的只读接口。
 *
 * @stability stable
 */
export type Signal<P = void> = Readonly<{
  trigger: [P] extends [void] ? () => TriggerResult : (payload: P) => TriggerResult
  triggerWithFailfast: [P] extends [void] ? () => TriggerResult : (payload: P) => TriggerResult
  receive(fn: (payload: P) => void): () => void
  cancelReceive(fn: (payload: P) => void): void
  isEmpty(): boolean
}>

type TriggerMode = 'all' | 'failfast'

/**
 * 创建一个无 payload 的 Signal。
 *
 * @stability stable
 */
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
    () => new SignalError({
      scene: 'reentrancy',
      message: 'Signal.trigger cannot be called reentrantly' }),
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
        throw new SignalError({
          scene: 'duplicate_handler',
          message: 'Signal.receive handler already registered' })
      } else {
        setHandlers(getHandlers().concat(fn))
        return () => cancelReceive(fn)
      }
    },
  }
}

export namespace Signal {
  /**
   * 只监听下一次触发。
   *
   * @stability stable
   */
  export function once<P>(sig: Signal<P>, fn: Handler<P>): () => void {
    const cancel = sig.receive((p) => {
      cancel()
      fn(p)
    })
    return cancel
  }

  /**
   * 等待下一次触发。
   *
   * @stability stable
   */
  export function wait<P>(sig: Signal<P>): Promise<P> {
    const [ waiting, done ] = Wait<P>()
    once(sig, done)
    return waiting
  }
}
