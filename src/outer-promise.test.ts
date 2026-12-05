import {
  OuterPromise,
  type OuterPromise as OuterPromiseType,
} from './outer-promise'

describe('OuterPromise', () => {
  test('返回 resolve、reject 与原生 Promise', () => {
    const [resolve, reject, promise] = OuterPromise<number>()

    expect([resolve, reject, promise]).toHaveLength(3)
    expect(resolve).toBeTypeOf('function')
    expect(reject).toBeTypeOf('function')
    expect(promise).toBeInstanceOf(Promise)
  })

  test('默认泛型可以无参数 resolve', async () => {
    const [resolve, , promise] = OuterPromise()

    resolve()

    await expect(promise).resolves.toBeUndefined()
  })

  test('resolve 使用传入值完成，并保留对象引用', async () => {
    const value = { count: 1 }
    const [resolve, , promise] = OuterPromise<typeof value>()

    resolve(value)

    await expect(promise).resolves.toBe(value)
  })

  test('resolve 会 assimilate PromiseLike', async () => {
    const [resolve, , promise] = OuterPromise<number>()

    resolve(Promise.resolve(42))

    await expect(promise).resolves.toBe(42)
  })

  test('resolve 后重复 settle 不改变结果', async () => {
    const [resolve, reject, promise] = OuterPromise<number>()

    resolve(1)
    resolve(2)
    reject(new Error('ignored'))

    await expect(promise).resolves.toBe(1)
  })

  test('reject 使用原始错误拒绝', async () => {
    const error = new Error('boom')
    const [, reject, promise] = OuterPromise<number>()

    reject(error)

    await expect(promise).rejects.toBe(error)
  })

  test('reject 无参数时 reason 为 undefined', async () => {
    const [, reject, promise] = OuterPromise()

    reject()

    await expect(promise).rejects.toBeUndefined()
  })

  test('reject 后重复 settle 不改变结果', async () => {
    const first = new Error('first')
    const second = new Error('second')
    const [resolve, reject, promise] = OuterPromise<number>()

    reject(first)
    resolve(1)
    reject(second)

    await expect(promise).rejects.toBe(first)
  })

  test('多个实例互不影响', async () => {
    const [resolve_a, , promise_a] = OuterPromise<number>()
    const [resolve_b, , promise_b] = OuterPromise<number>()

    resolve_b(2)
    expect(await promise_b).toBe(2)

    resolve_a(1)
    expect(await promise_a).toBe(1)
  })

  test('解构出的 resolve / reject 可独立使用', async () => {
    const tuple = OuterPromise<number>()
    const [resolve, reject, promise] = tuple

    resolve(42)
    await expect(promise).resolves.toBe(42)

    const error = new Error('reject')
    const second = OuterPromise<number>()
    const [, second_reject, second_promise] = second

    second_reject(error)
    await expect(second_promise).rejects.toBe(error)

    reject(new Error('ignored'))
  })

  test('resolve rejected thenable 会让外层 Promise 拒绝', async () => {
    const error = new Error('thenable')
    const [resolve, , promise] = OuterPromise<never>()

    resolve(Promise.reject(error))

    await expect(promise).rejects.toBe(error)
  })

  test('不会产生 unhandledRejection', async () => {
    const unhandled: unknown[] = []
    const handler = (reason: unknown) => {
      unhandled.push(reason)
    }

    process.on('unhandledRejection', handler)

    try {
      const [resolve, , promise] = OuterPromise<never>()
      resolve(Promise.reject(new Error('handled thenable')))

      await expect(promise).rejects.toThrow('handled thenable')
      // 给 Node 一个宏任务周期，确保 unhandledRejection 有机会触发。
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', handler)
    }
  })

  test('类型契约：resolve 接受值或 PromiseLike', async () => {
    const outer: OuterPromiseType<number> = OuterPromise<number>()
    const [resolve, reject, promise] = outer
    const value: number | PromiseLike<number> = 1

    resolve(value)
    await expect(promise).resolves.toBe(1)

    const failed: OuterPromiseType<void> = OuterPromise<void>()
    failed[1](new Error('failed'))
    await expect(failed[2]).rejects.toThrow('failed')

    reject(new Error('ignored'))
  })
})
