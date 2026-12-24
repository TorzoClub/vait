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

describe('Executor runExclusive', () => {
  test('等完调用前已入队的任务，并挡住调用后的任务', async () => {
    const executor = Executor({ capacity: 1 })
    const order: string[] = []
    const first_gate = deferred()
    const first = executor(async () => {
      order.push('A:start')
      await first_gate.promise
      order.push('A:end')
      return 'a'
    })
    const second = executor(() => {
      order.push('B')
      return 'b'
    })
    const idle = executor.waitIdle()
    const exclusive = executor.runExclusive(async () => {
      order.push('P')
      await nextMicrotask()
      order.push('P:end')
      return 'p'
    })
    const third = executor(() => {
      order.push('C')
      return 'c'
    })

    expect(order).toEqual(['A:start'])
    first_gate.resolve(undefined)

    expect(await exclusive).toBe('p')
    expect(order).toEqual([
      'A:start', 'A:end', 'B', 'P', 'P:end', 'C',
    ])
    expect(await Promise.all([first, second, third])).toEqual(['a', 'b', 'c'])
    await idle
  })

  test('空 Executor 也通过微任务启动回调，同步提交的后续任务仍被挡住', async () => {
    const executor = Executor()
    const order: string[] = []
    const exclusive = executor.runExclusive(() => {
      order.push('P')
      return 1
    })
    const later = executor(() => {
      order.push('C')
      return 2
    })

    expect(order).toEqual([])
    expect(await exclusive).toBe(1)
    expect(order).toEqual(['P', 'C'])
    expect(await later).toBe(2)
  })

  test('多个排他段按调用顺序串行，中间的任务位于对应边界之间', async () => {
    const executor = Executor({ capacity: 2 })
    const order: string[] = []
    const exclusive_gate = deferred()
    const exclusive_started = deferred()
    const first = executor.runExclusive(async () => {
      exclusive_started.resolve(undefined)
      order.push('P')
      await exclusive_gate.promise
      order.push('P:end')
      return 'p'
    })
    const between = executor(() => {
      order.push('X')
      return 'x'
    })
    const second = executor.runExclusive(() => {
      order.push('Q')
      return 'q'
    })
    const after_second = executor(() => {
      order.push('Y')
      return 'y'
    })
    const third = executor.runExclusive(() => {
      order.push('Q2')
      return 'q2'
    })

    await exclusive_started.promise
    expect(order).toEqual(['P'])
    exclusive_gate.resolve(undefined)

    expect(await Promise.all([first, second, third])).toEqual(['p', 'q', 'q2'])
    expect(await Promise.all([between, after_second])).toEqual(['x', 'y'])
    expect(order).toEqual(['P', 'P:end', 'X', 'Q', 'Y', 'Q2'])
  })

  test('先调用的空排他段排在后来提交的任务之前', async () => {
    const executor = Executor({ capacity: 2 })
    const order: string[] = []
    const first = executor.runExclusive(() => {
      order.push('P')
    })
    const second = executor.runExclusive(() => {
      order.push('Q')
    })
    const later = executor(() => {
      order.push('C')
    })

    await Promise.all([first, second, later])
    expect(order).toEqual(['P', 'Q', 'C'])
  })

  test('回调结果原样返回，回调失败也重新开闸', async () => {
    const executor = Executor({ capacity: 1 })
    const prior_error = new Error('prior')
    const failed = executor(async () => {
      throw prior_error
    })
    const callback_gate = deferred()
    const callback_started = deferred()
    const exclusive_error = new Error('exclusive')
    const exclusive = executor.runExclusive(async () => {
      callback_started.resolve(undefined)
      await callback_gate.promise
      throw exclusive_error
    })
    let after_started = false
    const after = executor(() => {
      after_started = true
      return 'after'
    })

    await expect(failed).rejects.toBe(prior_error)
    await callback_started.promise
    expect(after_started).toBe(false)

    callback_gate.resolve(undefined)
    await expect(exclusive).rejects.toBe(exclusive_error)
    expect(after_started).toBe(true)
    expect(await after).toBe('after')
    await expect(executor.waitIdle()).resolves.toBeUndefined()
  })

  test('同步返回值与同步异常', async () => {
    const executor = Executor()
    const error = new Error('sync exclusive')

    expect(await executor.runExclusive(() => 42)).toBe(42)
    await expect(executor.runExclusive(() => {
      throw error
    })).rejects.toBe(error)
    expect(await executor(() => 'ok')).toBe('ok')
  })

  test('capacity 与排他段独立，暂停时等待前序，扩容不能越闸', async () => {
    const paused = Executor({ capacity: 0 })
    const paused_order: string[] = []
    const queued = paused(() => {
      paused_order.push('queued')
      return 1
    })
    const paused_exclusive = paused.runExclusive(() => {
      paused_order.push('exclusive')
      return 2
    })

    await nextMicrotask()
    expect(paused_order).toEqual([])
    paused.setCapacity(1)
    expect(await paused_exclusive).toBe(2)
    expect(paused_order).toEqual(['queued', 'exclusive'])
    expect(await queued).toBe(1)

    const empty_paused = Executor({ capacity: 0 })
    let empty_paused_post_started = false
    const empty_paused_exclusive = empty_paused.runExclusive(() => 7)
    const empty_paused_post = empty_paused(() => {
      empty_paused_post_started = true
    })
    expect(await empty_paused_exclusive).toBe(7)
    expect(empty_paused_post_started).toBe(false)
    empty_paused.setCapacity(1)
    await empty_paused_post

    const executor = Executor({ capacity: 1 })
    const first_gate = deferred()
    const first = executor(async () => {
      await first_gate.promise
    })
    const exclusive_started = deferred()
    const exclusive_gate = deferred()
    const exclusive = executor.runExclusive(async () => {
      exclusive_started.resolve(undefined)
      await exclusive_gate.promise
    })
    let post_started = false
    const post = executor(() => {
      post_started = true
      return 'post'
    })

    executor.setCapacity(3)
    expect(post_started).toBe(false)
    first_gate.resolve(undefined)
    await exclusive_started.promise
    expect(post_started).toBe(false)

    executor.setCapacity(0)
    exclusive_gate.resolve(undefined)
    await exclusive
    expect(post_started).toBe(false)

    executor.setCapacity(2)
    expect(await post).toBe('post')
    expect(executor.getCapacity()).toBe(2)
    await first
  })

  test('waitIdle 把排他段及其后续任务都算作未空闲', async () => {
    const executor = Executor({ capacity: 1 })
    const order: string[] = []
    const first_gate = deferred()
    const first = executor(async () => {
      order.push('A')
      await first_gate.promise
    })
    const exclusive_started = deferred()
    const exclusive_gate = deferred()
    const exclusive = executor.runExclusive(async () => {
      exclusive_started.resolve(undefined)
      order.push('P')
      await exclusive_gate.promise
    })
    const post_started = deferred()
    const post_gate = deferred()
    const post = executor(async () => {
      post_started.resolve(undefined)
      order.push('C')
      await post_gate.promise
    })
    let idle = false
    const idle_done = executor.waitIdle().then(() => {
      idle = true
    })

    first_gate.resolve(undefined)
    await exclusive_started.promise
    expect(idle).toBe(false)
    await nextMicrotask()
    expect(idle).toBe(false)

    exclusive_gate.resolve(undefined)
    await post_started.promise
    expect(idle).toBe(false)
    await nextMicrotask()
    expect(idle).toBe(false)

    post_gate.resolve(undefined)
    await idle_done
    expect(idle).toBe(true)
    await Promise.all([first, exclusive, post])
  })

  test('后段激活时同步提交的新任务不会越过更早排队的任务', async () => {
    const executor = Executor({ capacity: 1 })
    const order: string[] = []
    const exclusive_started = deferred()
    const exclusive_gate = deferred()
    const exclusive = executor.runExclusive(async () => {
      exclusive_started.resolve(undefined)
      await exclusive_gate.promise
    })
    let reentrant: Promise<number> | undefined
    const first = executor(async () => {
      order.push('C')
      reentrant = executor(async () => {
        order.push('E')
        return 5
      })
      order.push('C:end')
      return 3
    })
    const second = executor(async () => {
      order.push('D')
      return 4
    })

    await exclusive_started.promise
    exclusive_gate.resolve(undefined)
    expect(await Promise.all([exclusive, first, second])).toEqual([undefined, 3, 4])
    expect(await reentrant).toBe(5)
    expect(order).toEqual(['C', 'C:end', 'D', 'E'])
  })

  test('任务同步启动时调用 runExclusive 会排在该任务之后', async () => {
    const executor = Executor({ capacity: 1 })
    const order: string[] = []
    const exclusive_gate = deferred()
    const exclusive = executor.runExclusive(async () => {
      await exclusive_gate.promise
    })
    let nested: Promise<void> | undefined
    const first = executor(() => {
      order.push('C')
      nested = executor.runExclusive(() => {
        order.push('Q')
      })
    })
    const second = executor(() => {
      order.push('D')
    })

    exclusive_gate.resolve(undefined)
    await Promise.all([exclusive, first, second])
    await nested
    expect(order).toEqual(['C', 'D', 'Q'])
  })

  test('排他回调内提交的任务只能在回调结束后启动', async () => {
    const executor = Executor({ capacity: 3 })
    const order: string[] = []
    let post: Promise<number> | undefined
    const exclusive = executor.runExclusive(async () => {
      order.push('P:start')
      post = executor(async () => {
        order.push('C')
        return 3
      })
      await nextMicrotask()
      expect(order).toEqual(['P:start'])
      order.push('P:end')
      return 7
    })

    expect(await exclusive).toBe(7)
    expect(await post).toBe(3)
    expect(order).toEqual(['P:start', 'P:end', 'C'])
  })
})
