type Resolve<T> = (value: T | PromiseLike<T>) => void
type Reject = (reason?: unknown) => void
/**
 * 外部 resolve / reject 与 Promise 的只读三元组。
 *
 * @stability stable
 */
export type OuterPromise<T = void> = readonly [ Resolve<T>, Reject, Promise<T> ]

/**
 * 创建一个可由外部结算的 Promise 三元组。
 *
 * @stability stable
 */
export function OuterPromise(): OuterPromise
export function OuterPromise<T>(): OuterPromise<T>
export function OuterPromise<T>(): OuterPromise<T> {
  let resolve: undefined | Resolve<T>
  let reject: undefined | Reject

  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return [
    resolve as Resolve<T>,
    reject as Reject,
    promise,
  ] as const
}
