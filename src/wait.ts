import { OuterPromise } from './outer-promise'

type Go<T> = (v: T) => void
type RejectWaiting = (reason?: unknown) => void
type Waiting<T> = Promise<T>

/**
 * 等待被 cancel 时产生的错误。
 *
 * @stability stable
 */
export class WaitingRejected extends Error {}

/**
 * 等待三元组：`[promise, go, cancel]`。
 *
 * @stability stable
 */
export type Wait<T = void> = readonly [Waiting<T>, Go<T>, RejectWaiting]

/**
 * 创建一个可由外部完成的等待三元组。
 *
 * @stability stable
 */
export function Wait(): Wait
export function Wait<T>(): Wait<T>
export function Wait<T>() {
  const [ resolve, reject, promise ] = OuterPromise<T>()
  return [
    promise,
    resolve,
    (cause?: unknown) => reject(
      new WaitingRejected('Waiting was cancel', { cause })
    )
  ] as const
}
