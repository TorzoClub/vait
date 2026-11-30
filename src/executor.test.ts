import { nextMicrotask } from './next-microtask'
import { Executor } from './executor'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

describe('Executor', () => {
  test('默认容量为 1，按调用顺序执行', async () => {
    const executor = Executor()
    const order: number[] = []
    const gate = deferred()

    const first = executor(async () => {
      order.push(1)
      await gate.promise
      return 1
    })
    const second = executor(async () => {
      order.push(2)
      return 2
    })

    await nextMicrotask()
    expect(order).toEqual([1])

    gate.resolve(undefined)
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(order).toEqual([1, 2])
  })

  test('capacity 控制并发上限', async () => {
    const executor = Executor({ capacity: 3 })
    const gate = deferred()
    let active = 0
    let max_active = 0

    const tasks = Array.from({ length: 6 }, (_, i) => (
      executor(async () => {
        active += 1
        max_active = Math.max(max_active, active)
        await gate.promise
        active -= 1
        return i
      })
    ))

    await nextMicrotask()
    expect(active).toBe(3)
    expect(max_active).toBe(3)

    gate.resolve(undefined)
    expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3, 4, 5])
    expect(max_active).toBe(3)
  })

  test('setCapacity 动态扩容，排队任务随后启动', async () => {
    const executor = Executor()
    const gates = [deferred(), deferred(), deferred()]
    const started: number[] = []

    const tasks = gates.map((gate, i) => (
      executor(async () => {
        started.push(i)
        await gate.promise
        return i
      })
    ))

    await nextMicrotask()
    expect(started).toEqual([0])

    executor.setCapacity(3)
    expect(started).toEqual([0, 1, 2])

    for (const gate of gates) {
      gate.resolve(undefined)
    }
    expect(await Promise.all(tasks)).toEqual([0, 1, 2])
  })

  test('capacity 0 时只排队，扩容后执行', async () => {
    const executor = Executor({ capacity: 0 })
    let started = false
    const gate = deferred()

    const task = executor(async () => {
      started = true
      await gate.promise
      return 1
    })

    await nextMicrotask()
    expect(started).toBe(false)

    executor.setCapacity(1)
    expect(started).toBe(true)

    gate.resolve(undefined)
    expect(await task).toBe(1)
  })

  test('任务失败或同步抛错只拒绝自身，不阻断后续任务', async () => {
    const executor = Executor()
    const error = new Error('boom')

    const failure = executor(async () => {
      throw error
    })
    const sync_failure = executor(() => {
      throw error
    })
    const success = executor(async () => 'ok')

    await expect(failure).rejects.toBe(error)
    await expect(sync_failure).rejects.toBe(error)
    expect(await success).toBe('ok')
  })

  test('任务内再次调用 executor 不会死锁', async () => {
    const executor = Executor({ capacity: 1 })
    let nested: Promise<number> | undefined

    const outer = executor(async () => {
      nested = executor(async () => 2)
      return 1
    })

    expect(await outer).toBe(1)
    expect(nested).toBeDefined()
    expect(await nested!).toBe(2)
  })

  test('ExecutorOptions 与 setCapacity 参数校验', () => {
    expect(() => Executor({ capacity: -1 })).toThrow(RangeError)
    expect(() => Executor({ capacity: -1.5 })).toThrow(RangeError)
    expect(() => Executor({ capacity: -Infinity })).toThrow(RangeError)
    expect(() => Executor({ capacity: 1.5 })).toThrow(RangeError)
    expect(() => Executor({ capacity: NaN })).toThrow(RangeError)
    expect(() => Executor({ capacity: '1' as any })).toThrow(TypeError)
    expect(() => Executor({ capacity: 0 })).not.toThrow()
    expect(() => Executor({ capacity: Infinity })).not.toThrow()

    const executor = Executor()
    expect(() => executor.setCapacity(-1)).toThrow(RangeError)
    expect(() => executor.setCapacity(-1.5)).toThrow(RangeError)
    expect(() => executor.setCapacity(1.5)).toThrow(RangeError)
    expect(() => executor.setCapacity(NaN)).toThrow(RangeError)
    expect(() => executor.setCapacity('1' as any)).toThrow(TypeError)
    expect(() => executor.setCapacity(Infinity)).not.toThrow()
  })
})
