import { nextMicrotask } from '../next-microtask'
import { TaskRunner } from './task-runner'

function expectVoid(value: void) {
  expect(value).toBeUndefined()
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(res => {
    resolve = () => res(undefined)
  })
  return { promise, resolve }
}

describe('TaskRunner', () => {
  test('任务真实执行并在 settle 后返回结果', async () => {
    const runner = TaskRunner()
    const gate = deferred()
    const events: string[] = []
    let settled = false

    const running = runner.runTask(async () => {
      events.push('start')
      await gate.promise
      events.push('end')
      return { answer: 42 }
    }).then((result) => {
      settled = true
      return result
    })

    expect(events).toEqual([])
    expect(settled).toBe(false)

    await nextMicrotask()
    expect(events).toEqual(['start'])
    expect(settled).toBe(false)
    expect(runner.isFull()).toBe(true)

    gate.resolve()

    const result = await running
    expect(result).toEqual({ scene: 'resolve', value: { answer: 42 } })
    expect(events).toEqual(['start', 'end'])
    expect(settled).toBe(true)
    expect(runner.isFull()).toBe(false)

    expect(await runner.runTask(async () => 'after')).toEqual({
      scene: 'resolve',
      value: 'after',
    })
  })

  test('容量 1 时满员返回 overflow，任务体不执行，完成后可重试', async () => {
    const runner = TaskRunner()
    const gate = deferred()
    const events: string[] = []

    const first = runner.runTask(async () => {
      events.push('first')
      await gate.promise
      return 1
    })

    await nextMicrotask()
    expect(events).toEqual(['first'])

    const second_body = async () => {
      events.push('second')
      return 2
    }

    const overflow = await runner.runTask(second_body)
    expect(overflow).toEqual({ scene: 'overflow' })

    await nextMicrotask()
    expect(events).toEqual(['first'])

    gate.resolve()
    expect(await first).toEqual({ scene: 'resolve', value: 1 })

    expect(await runner.runTask(second_body)).toEqual({
      scene: 'resolve',
      value: 2,
    })
    expect(events).toEqual(['first', 'second'])
  })

  test('容量 2 时两个任务真实并发，第三个 overflow', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(2))

    const gates = [deferred(), deferred()]
    const events: string[] = []
    let active = 0
    let max_active = 0

    const task = (index: number) => async () => {
      active += 1
      max_active = Math.max(max_active, active)
      events.push(`task-${index}:start`)
      await gates[index].promise
      events.push(`task-${index}:end`)
      active -= 1
      return index
    }

    const first = runner.runTask(task(0))
    const second = runner.runTask(task(1))

    await nextMicrotask()
    expect(events).toEqual(['task-0:start', 'task-1:start'])
    expect(max_active).toBe(2)

    const overflow = await runner.runTask(async () => {
      events.push('task-2:start')
      return 2
    })
    expect(overflow).toEqual({ scene: 'overflow' })

    await nextMicrotask()
    expect(events).toEqual(['task-0:start', 'task-1:start'])

    gates[0].resolve()
    gates[1].resolve()

    expect(await Promise.all([first, second])).toEqual([
      { scene: 'resolve', value: 0 },
      { scene: 'resolve', value: 1 },
    ])
    expect(events).toEqual([
      'task-0:start',
      'task-1:start',
      'task-0:end',
      'task-1:end',
    ])
    expect(active).toBe(0)
    expect(max_active).toBe(2)
  })

  test('capacity 0 时任务体不执行，恢复容量后真正执行', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(0))

    const events: string[] = []
    const body = async () => {
      events.push('run')
      return 1
    }

    expect(await runner.runTask(body)).toEqual({ scene: 'overflow' })
    expect(events).toEqual([])

    expectVoid(runner.setCapacity(1))
    expect(await runner.runTask(body)).toEqual({ scene: 'resolve', value: 1 })
    expect(events).toEqual(['run'])
  })

  test('capacity Infinity 时多个任务全部真实并发执行', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(Infinity))

    const gates = [deferred(), deferred(), deferred()]
    let active = 0
    let max_active = 0

    const tasks = gates.map((gate, index) => runner.runTask(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      await gate.promise
      active -= 1
      return index
    }))

    await nextMicrotask()
    expect(max_active).toBe(3)

    gates.forEach(gate => gate.resolve())

    expect(await Promise.all(tasks)).toEqual([
      { scene: 'resolve', value: 0 },
      { scene: 'resolve', value: 1 },
      { scene: 'resolve', value: 2 },
    ])
    expect(active).toBe(0)
  })

  test('任务失败被转为 reject 结果，且不阻塞后续任务', async () => {
    const runner = TaskRunner()
    const error = new Error('boom')
    const events: string[] = []

    const failed = await runner.runTask(async () => {
      events.push('throw')
      throw error
    })

    expect(failed).toEqual({ scene: 'reject', error })
    if (failed.scene === 'reject') {
      expect(failed.error).toBe(error)
    }

    const raw = await runner.runTask(() => {
      events.push('raw')
      return Promise.reject('raw')
    })
    expect(raw).toEqual({ scene: 'reject', error: 'raw' })

    const success = await runner.runTask(async () => {
      events.push('success')
      return 'ok'
    })
    expect(success).toEqual({ scene: 'resolve', value: 'ok' })
    expect(events).toEqual(['throw', 'raw', 'success'])
  })

  test('扩容后原本 overflow 的任务真正开始执行', async () => {
    const runner = TaskRunner()

    const first_gate = deferred()
    const second_gate = deferred()
    const events: string[] = []
    let active = 0
    let max_active = 0

    const first = runner.runTask(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      events.push('first:start')
      await first_gate.promise
      events.push('first:end')
      active -= 1
      return 1
    })

    await nextMicrotask()
    expect(events).toEqual(['first:start'])

    const blocked = await runner.runTask(async () => {
      events.push('blocked')
      return 2
    })
    expect(blocked).toEqual({ scene: 'overflow' })

    expectVoid(runner.setCapacity(2))

    const second = runner.runTask(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      events.push('second:start')
      await second_gate.promise
      events.push('second:end')
      active -= 1
      return 2
    })

    await nextMicrotask()
    expect(events).toEqual(['first:start', 'second:start'])
    expect(max_active).toBe(2)

    first_gate.resolve()
    second_gate.resolve()

    expect(await first).toEqual({ scene: 'resolve', value: 1 })
    expect(await second).toEqual({ scene: 'resolve', value: 2 })
    expect(events).toEqual([
      'first:start',
      'second:start',
      'first:end',
      'second:end',
    ])
  })

  test('运行中下调容量不影响已运行任务，只阻止新任务', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(Infinity))

    const gates = [deferred(), deferred(), deferred()]
    const events: string[] = []

    const tasks = gates.map((gate, index) => runner.runTask(async () => {
      events.push(`task-${index}`)
      await gate.promise
      return index
    }))

    await nextMicrotask()
    expect(events).toEqual(['task-0', 'task-1', 'task-2'])

    expectVoid(runner.setCapacity(1))

    const blocked = await runner.runTask(async () => {
      events.push('blocked')
      return 3
    })
    expect(blocked).toEqual({ scene: 'overflow' })
    expect(events).toEqual(['task-0', 'task-1', 'task-2'])

    gates.forEach(gate => gate.resolve())
    expect(await Promise.all(tasks)).toEqual([
      { scene: 'resolve', value: 0 },
      { scene: 'resolve', value: 1 },
      { scene: 'resolve', value: 2 },
    ])
  })

  test('setCapacity 参数校验，失败时不改变原容量', async () => {
    const runner = TaskRunner()

    expect(() => runner.setCapacity(-1)).toThrow(RangeError)
    expect(() => runner.setCapacity(-1.5)).toThrow(RangeError)
    expect(() => runner.setCapacity(-Infinity)).toThrow(RangeError)
    expect(() => runner.setCapacity(0.5)).toThrow(TypeError)
    expect(() => runner.setCapacity(1.5)).toThrow(TypeError)
    expect(() => runner.setCapacity(NaN)).toThrow(TypeError)

    const gate = deferred()
    const events: string[] = []

    const first = runner.runTask(async () => {
      events.push('first')
      await gate.promise
      return 1
    })

    await nextMicrotask()
    expect(events).toEqual(['first'])

    const overflow = await runner.runTask(async () => {
      events.push('second')
      return 2
    })
    expect(overflow).toEqual({ scene: 'overflow' })
    expect(events).toEqual(['first'])

    gate.resolve()
    expect(await first).toEqual({ scene: 'resolve', value: 1 })

    const fresh = TaskRunner()
    expectVoid(fresh.setCapacity(Infinity))
    expectVoid(fresh.setCapacity(0))
    expectVoid(fresh.setCapacity(3))
  })

  test('重入：满员时内层 overflow，外层正常完成且之后可重试', async () => {
    const runner = TaskRunner()
    const events: string[] = []

    const outer = await runner.runTask(async () => {
      events.push('outer')
      const inner = await runner.runTask(async () => {
        events.push('inner')
        return 'inner-value'
      })
      return inner
    })

    expect(outer).toEqual({
      scene: 'resolve',
      value: { scene: 'overflow' },
    })
    expect(events).toEqual(['outer'])

    const retried = await runner.runTask(async () => {
      events.push('inner-retry')
      return 'inner-value'
    })
    expect(retried).toEqual({ scene: 'resolve', value: 'inner-value' })
    expect(events).toEqual(['outer', 'inner-retry'])
  })

  test('重入：容量允许时内层任务真实执行，并复用内层释放的槽位', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(2))

    const events: string[] = []
    let active = 0
    let max_active = 0

    const result = await runner.runTask(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      events.push('outer:start')

      const first = await runner.runTask(async () => {
        active += 1
        max_active = Math.max(max_active, active)
        events.push('inner-1:run')
        active -= 1
        return 1
      })

      const second = await runner.runTask(async () => {
        active += 1
        max_active = Math.max(max_active, active)
        events.push('inner-2:run')
        active -= 1
        return 2
      })

      active -= 1
      events.push('outer:end')
      return [first, second]
    })

    expect(result).toEqual({
      scene: 'resolve',
      value: [
        { scene: 'resolve', value: 1 },
        { scene: 'resolve', value: 2 },
      ],
    })
    expect(events).toEqual([
      'outer:start',
      'inner-1:run',
      'inner-2:run',
      'outer:end',
    ])
    expect(max_active).toBe(2)
    expect(active).toBe(0)
  })

  test('重入：未 await 的内层任务在外层结束后继续执行', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(2))

    const gate = deferred()
    const events: string[] = []
    let inner_promise: Promise<unknown> | undefined

    const outer = await runner.runTask(async () => {
      events.push('outer')
      inner_promise = runner.runTask(async () => {
        events.push('inner:start')
        await gate.promise
        events.push('inner:end')
        return 99
      })
      return 'outer-done'
    })

    expect(outer).toEqual({ scene: 'resolve', value: 'outer-done' })

    await nextMicrotask()
    expect(events).toEqual(['outer', 'inner:start'])
    expect(inner_promise).toBeDefined()
    expect(runner.isFull()).toBe(false)

    const other = await runner.runTask(async () => {
      events.push('other')
      return 'other-done'
    })
    expect(other).toEqual({ scene: 'resolve', value: 'other-done' })
    expect(events).toEqual(['outer', 'inner:start', 'other'])

    gate.resolve()
    expect(await inner_promise).toEqual({ scene: 'resolve', value: 99 })
    expect(events).toEqual(['outer', 'inner:start', 'other', 'inner:end'])
  })

  test('重入：递归调用在容量 Infinity 下执行到底', async () => {
    const runner = TaskRunner()
    expectVoid(runner.setCapacity(Infinity))

    const events: number[] = []

    async function descend(depth: number): Promise<number[]> {
      const result = await runner.runTask(async () => {
        events.push(depth)
        if (depth === 0) {
          return [0]
        }
        const child = await descend(depth - 1)
        return [depth, ...child]
      })

      if (result.scene === 'overflow') {
        throw new Error('unexpected overflow')
      } else if (result.scene === 'reject') {
        throw result.error
      } else {
        return result.value
      }
    }

    expect(await descend(3)).toEqual([3, 2, 1, 0])
    expect(events).toEqual([3, 2, 1, 0])
    expect(runner.isFull()).toBe(false)
  })

  test('多个 TaskRunner 实例的实际执行互不影响', async () => {
    const runner_a = TaskRunner()
    const runner_b = TaskRunner()

    const gate = deferred()
    const events: string[] = []

    const a_task = runner_a.runTask(async () => {
      events.push('a:start')
      await gate.promise
      events.push('a:end')
      return 'a'
    })

    await nextMicrotask()
    expect(events).toEqual(['a:start'])

    const b_result = await runner_b.runTask(async () => {
      events.push('b')
      return 'b'
    })
    expect(b_result).toEqual({ scene: 'resolve', value: 'b' })
    expect(events).toEqual(['a:start', 'b'])

    gate.resolve()
    expect(await a_task).toEqual({ scene: 'resolve', value: 'a' })
    expect(events).toEqual(['a:start', 'b', 'a:end'])
  })
})
