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

describe('Executor waitIdle / capacity', () => {
  test('getCapacity 返回当前容量', () => {
    const executor = Executor({ capacity: 2 })
    expect(executor.getCapacity()).toBe(2)
    executor.setCapacity(4)
    expect(executor.getCapacity()).toBe(4)
    executor.setCapacity(0)
    expect(executor.getCapacity()).toBe(0)
  })

  test('waitIdle 等待所有已入队任务结束', async () => {
    const executor = Executor({ capacity: 2 })
    const gates = [deferred(), deferred(), deferred()]
    const started: number[] = []
    const tasks = gates.map((gate, i) => executor(async () => {
      started.push(i)
      await gate.promise
      return i
    }))

    let done = false
    const idle_done = executor.waitIdle().then(() => { done = true })

    await nextMicrotask()
    expect(started).toEqual([0, 1])
    expect(done).toBe(false)

    gates[0].resolve(undefined)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(started).toEqual([0, 1, 2])
    expect(done).toBe(false)

    gates[1].resolve(undefined)
    gates[2].resolve(undefined)
    await idle_done

    expect(done).toBe(true)
    expect(await Promise.all(tasks)).toEqual([0, 1, 2])
  })

  test('waitIdle 会等待 capacity 0 时排队的任务', async () => {
    const executor = Executor({ capacity: 0 })
    const gate = deferred()
    let done = false

    const task = executor(async () => {
      await gate.promise
    })
    const idle_done = executor.waitIdle().then(() => { done = true })

    await nextMicrotask()
    expect(done).toBe(false)

    executor.setCapacity(1)
    gate.resolve(undefined)

    await idle_done
    expect(done).toBe(true)
    await task
  })

  test('waitIdle 不会因为任务失败而拒绝', async () => {
    const executor = Executor({ capacity: 1 })
    const error = new Error('boom')

    const failure = executor(async () => {
      throw error
    })
    const success = executor(async () => 'ok')
    const idle_done = executor.waitIdle()

    await expect(failure).rejects.toBe(error)
    await expect(success).resolves.toBe('ok')
    await expect(idle_done).resolves.toBeUndefined()
  })

  test('waitIdle 会包含等待期间新入队的任务', async () => {
    const executor = Executor({ capacity: 1 })
    const gate = deferred()
    let second_done = false

    const first = executor(async () => {
      await gate.promise
    })
    const idle_done = executor.waitIdle()
    const second = executor(async () => {
      second_done = true
    })

    gate.resolve(undefined)
    await idle_done
    expect(second_done).toBe(true)
    await Promise.all([first, second])
  })

  test('waitIdle 在空闲时立即完成，且支持多个等待者', async () => {
    const executor = Executor()

    await expect(executor.waitIdle()).resolves.toBeUndefined()

    const gate = deferred()
    const task = executor(async () => { await gate.promise })
    const first = executor.waitIdle()
    const second = executor.waitIdle()

    gate.resolve(undefined)
    await Promise.all([first, second])
    await task
  })

  test('支持同步任务函数', async () => {
    const executor = Executor({ capacity: 1 })

    expect(await executor(() => 42)).toBe(42)
    await expect(executor(() => { throw new Error('sync') })).rejects.toThrow('sync')
    await expect(executor.waitIdle()).resolves.toBeUndefined()
  })
})
