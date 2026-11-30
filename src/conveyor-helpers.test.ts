import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  Conveyor,
  type Processor,
  type RetireResult,
} from './conveyor'
import {
  ProcessorWithTimer,
  sendWithTimer,
} from './conveyor-helpers'
import { Memory } from './memory'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sendWithTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('waiting 阶段超时：默认 onTimeout 按 retire_cause 退休', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const task = sendWithTimer(con, 1, { time: 1000, retire_cause: 'timeout' })
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(999)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(1)
    const result = await task.getResult()
    expect(result).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })
  })

  test('overflow 结果也会取消计时', async () => {
    const onTimeout = vi.fn()
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)
    con.setBacklogsLimit(0)

    const task = sendWithTimer(con, 1, {
      time: 1000,
      retire_cause: 'timeout',
      onTimeout,
    })

    expect(await task.getResult()).toEqual({ scene: 'overflow' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  test('任务先结算时自动取消计时，不会误 retire', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)

    const task = sendWithTimer(con, 1, { time: 1000, retire_cause: 'timeout' })
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 1 })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(con.getTaskStatus(task.handle)).toBe('done')
  })

  test('任务被外部 retire 后取消计时，不再触发 onTimeout', async () => {
    const onTimeout = vi.fn()
    const con = Conveyor<number, void, 'outside'>(async () => {})
    con.setCapacity(0)

    const task = sendWithTimer(con, 1, { time: 1000, onTimeout })
    con.retireOne(task.handle, { cause: 'outside' })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'outside',
    })
  })

  test('onTimeout 收到 retireThis / payload / elapsed_time', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const contexts: Array<{
      payload: number
      elapsed_time: number
      retireThis: (opts?: { cause?: 'timeout' } | 'timeout') => RetireResult
    }> = []

    const task = sendWithTimer(con, 42, {
      time: 100,
      retire_cause: 'timeout',
      onTimeout({ retireThis, payload, elapsed_time }) {
        contexts.push({ payload, elapsed_time, retireThis })
        retireThis({ cause: 'timeout' })
      },
    })

    await vi.advanceTimersByTimeAsync(100)

    expect(contexts).toHaveLength(1)
    expect(contexts[0].payload).toBe(42)
    expect(contexts[0].elapsed_time).toBe(100)
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })
  })

  test('retireThis 也接受裸 cause，并可用于自定义 onTimeout', async () => {
    const con = Conveyor<number, number, 'timeout' | 'outside'>(async n => n)
    con.setCapacity(0)

    const task = sendWithTimer(con, 1, {
      time: 100,
      retire_cause: 'timeout',
      onTimeout({ retireThis }) {
        retireThis('outside')
      },
    })

    await vi.advanceTimersByTimeAsync(100)
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'outside',
    })
  })

  test('time 为 Memory 时，运行中修改会按总时长重新计算', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const time = Memory(1000)
    const task = sendWithTimer(con, 1, { time, retire_cause: 'timeout' })

    await vi.advanceTimersByTimeAsync(100)
    time.update(150) // 已过 100ms，总时长改为 150ms，还剩 50ms

    await vi.advanceTimersByTimeAsync(49)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(1)
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })
  })

  test('time 的 Memory 改成 -1 会停用，再改回正数会重新开始计时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const time = Memory(100)
    const task = sendWithTimer(con, 1, { time, retire_cause: 'timeout' })

    await vi.advanceTimersByTimeAsync(50)
    time.update(-1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    time.update(20_000) // 从恢复时刻重新开始计时
    await vi.advanceTimersByTimeAsync(19_999)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(1)
    expect((await task.getResult()).scene).toBe('retired/in_waiting')
  })

  test('time 为 -1 表示不超时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const task = sendWithTimer(con, 1, { time: -1, retire_cause: 'timeout' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    con.setCapacity(1)
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('运行中把 Memory 改成非法值会 warn，但保留原有 timer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const time = Memory(100)
    const task = sendWithTimer(con, 1, { time, retire_cause: 'timeout' })

    await vi.advanceTimersByTimeAsync(50)
    time.update(0)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(50)
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })
  })

  test('time 非法时同步抛错，且不会入队', () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)

    expect(() => sendWithTimer(con, 1, { time: 0, retire_cause: 'timeout' })).toThrow(RangeError)
    expect(() => sendWithTimer(con, 1, { time: -2, retire_cause: 'timeout' })).toThrow(RangeError)
    expect(() => sendWithTimer(con, 1, { time: Infinity, retire_cause: 'timeout' })).toThrow(TypeError)
    expect(() => sendWithTimer(con, 1, { time: 1.5, retire_cause: 'timeout' })).toThrow(TypeError)
    expect(() => sendWithTimer(con, 1, { time: NaN, retire_cause: 'timeout' })).toThrow(TypeError)
    expect(() => sendWithTimer(con, 1, { time: Memory(-5), retire_cause: 'timeout' })).toThrow(RangeError)

    expect(con.getBacklogs()).toEqual([])
    expect(con.getState()).toBe('idle')
  })
})

describe('ProcessorWithTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('processing 超时：默认 onTimeout 退休当前任务', async () => {
    const gate = deferred()
    const onTimeout = vi.fn()

    const con = Conveyor<number, void, 'timeout'>(ProcessorWithTimer({
      time: 100,
      retire_cause: 'timeout',
      onTimeout(context) {
        onTimeout(context)
        context.retireThis({ cause: 'timeout' })
      },
      async processor() {
        await gate.promise
      },
    }))

    const task = con.send(1)
    expect(con.getTaskStatus(task.handle)).toBe('processing')

    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onTimeout.mock.calls[0][0].payload).toBe(1)
    expect(onTimeout.mock.calls[0][0].elapsed_time).toBe(100)

    const result = await task.getResult()
    expect(result).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })

  test('接受 cause 类型明确的 processor', async () => {
    const processor: Processor<number, void, 'timeout'> = async () => {}
    const con = Conveyor<number, void, 'timeout'>(ProcessorWithTimer({
      time: 100,
      retire_cause: 'timeout',
      processor,
    }))

    expect(await con.send(1).getResult()).toEqual({
      scene: 'done',
      return_value: undefined,
    })
  })

  test('不传 onTimeout 时默认按 retire_cause 退休', async () => {
    const gate = deferred()

    const con = Conveyor<number, void, 'timeout'>(ProcessorWithTimer({
      time: 100,
      retire_cause: 'timeout',
      async processor() {
        await gate.promise
      },
    }))

    const task = con.send(1)
    await vi.advanceTimersByTimeAsync(100)

    expect(await task.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })

  test('onTimeout 可以不退休，让任务继续完成', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, number, 'timeout'>(ProcessorWithTimer({
      time: 100,
      retire_cause: 'timeout',
      onTimeout,
      async processor(payload) {
        await new Promise(resolve => setTimeout(resolve, 300))
        return payload * 2
      },
    }))

    const task = con.send(3)
    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(con.getTaskStatus(task.handle)).toBe('processing')

    await vi.advanceTimersByTimeAsync(200)
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 6 })
  })

  test('processor 先完成时不触发 onTimeout', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, number, 'timeout'>(ProcessorWithTimer({
      time: 1000,
      onTimeout,
      async processor(payload) {
        return payload * 2
      },
    }))

    const task = con.send(2)
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 4 })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  test('任务被提前 retire 时取消计时，不再触发 onTimeout', async () => {
    const gate = deferred()
    const onTimeout = vi.fn()

    const con = Conveyor<number, void, 'timeout' | 'outside'>(ProcessorWithTimer({
      time: 1000,
      onTimeout,
      async processor() {
        await gate.promise
      },
    }))

    const task = con.send(1)
    expect(con.retireOne(task.handle, { cause: 'outside' })).toEqual({ scene: 'in_processing' })
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'outside',
    })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
    expect(con.getTaskStatus(task.handle)).toBe('retired/in_processing')

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })

  test('time 为 Memory 时，运行中修改会按总时长重新计算', async () => {
    const gate = deferred()
    const time = Memory(1000)

    const con = Conveyor<number, void, 'timeout'>(ProcessorWithTimer({
      time,
      retire_cause: 'timeout',
      async processor() {
        await gate.promise
      },
    }))

    const task = con.send(1)

    await vi.advanceTimersByTimeAsync(100)
    time.update(200) // 已过 100ms，总时长改为 200ms，还剩 100ms

    await vi.advanceTimersByTimeAsync(99)
    expect(con.getTaskStatus(task.handle)).toBe('processing')

    await vi.advanceTimersByTimeAsync(1)
    expect(con.getTaskStatus(task.handle)).toBe('retired/in_processing')
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })

  test('time 为 -1 表示不超时', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, number, 'timeout'>(ProcessorWithTimer({
      time: -1,
      onTimeout,
      async processor(payload) {
        return payload
      },
    }))

    expect(await con.send(1).getResult()).toEqual({ scene: 'done', return_value: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  test('time 非法时在构造阶段抛错', () => {
    const processor = async (n: number) => n

    expect(() => ProcessorWithTimer({ time: 0, processor })).toThrow(RangeError)
    expect(() => ProcessorWithTimer({ time: -2, processor })).toThrow(RangeError)
    expect(() => ProcessorWithTimer({ time: Infinity, processor })).toThrow(TypeError)
    expect(() => ProcessorWithTimer({ time: 1.5, processor })).toThrow(TypeError)
    expect(() => ProcessorWithTimer({ time: NaN, processor })).toThrow(TypeError)
  })

  test('processor 可直接使用 retireThis 退休自己', async () => {
    const con = Conveyor<number, void, 'timeout'>(async (_, { retireThis }) => {
      retireThis({ cause: 'timeout' })
    })

    const task = con.send(1)
    expect(await task.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })
  })
})
