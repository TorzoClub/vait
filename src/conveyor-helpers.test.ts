import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  Conveyor,
  type ConveyorSendResult,
} from './conveyor'
import {
  isTimeoutResult,
  ProcessorTimer,
  SendTimer,
  TIMEOUT_RETIRE_CAUSE,
} from './conveyor-helpers'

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

describe('SendTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('waiting 阶段超时：retire 成 retired/in_waiting 并携带 cause', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const task = SendTimer(con, 1, { time: 1000, cause: 'timeout' })
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(999)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(1)
    const result = await task.getResult()
    expect(result).toEqual({
      scene: 'retired/in_waiting',
      cause: TIMEOUT_RETIRE_CAUSE,
    })
    expect(isTimeoutResult(result)).toBe(true)
    expect(con.getTaskStatus(task.handle)).toBe('retired/in_waiting')
  })

  test('任务先结算时自动取消计时，不会误 retire', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)

    const task = SendTimer(con, 1, { time: 1000, cause: 'timeout' })
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 1 })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(con.getTaskStatus(task.handle)).toBe('done')
  })

  test('支持自定义 cause', async () => {
    const con = Conveyor<number, number, 'timeout' | 'outside'>(async n => n)
    con.setCapacity(0)

    const task = SendTimer(con, 1, { time: 100, cause: 'outside' })
    await vi.advanceTimersByTimeAsync(100)

    const result = await task.getResult()
    expect(result).toEqual({ scene: 'retired/in_waiting', cause: 'outside' })
    expect(isTimeoutResult(result)).toBe(false)
  })

  test('time 为 Infinity 表示不超时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const task = SendTimer(con, 1, { time: Infinity, cause: 'timeout' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(con.getTaskStatus(task.handle)).toBe('waiting')

    con.setCapacity(1)
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('time 非法时同步抛错，且不会入队', () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)

    expect(() => SendTimer(con, 1, { time: -1, cause: 'timeout' })).toThrow(RangeError)
    expect(() => SendTimer(con, 1, { time: 1.5, cause: 'timeout' })).toThrow(TypeError)
    expect(() => SendTimer(con, 1, { time: NaN, cause: 'timeout' })).toThrow(TypeError)

    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
    expect(con.getState()).toBe('idle')
  })
})

describe('ProcessorTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('processing 超时触发 onTimeout，任务可被 retire 为 retired/in_processing', async () => {
    const gate = deferred()
    const onTimeout = vi.fn()

    const con = Conveyor<number, void, 'timeout'>(ProcessorTimer({
      time: 100,
      onTimeout(handle) {
        onTimeout(handle)
        con.retireOne(handle, { cause: 'timeout' })
      },
      async processor() {
        await gate.promise
      },
    }))

    const task = con.send(1)
    expect(con.getTaskStatus(task.handle)).toBe('processing')

    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onTimeout).toHaveBeenCalledWith(task.handle)

    const result = await task.getResult()
    expect(result).toEqual({
      scene: 'retired/in_processing',
      cause: TIMEOUT_RETIRE_CAUSE,
    })
    expect(isTimeoutResult(result)).toBe(true)
    expect(con.getTaskStatus(task.handle)).toBe('retired/in_processing')

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(con.getTaskStatus(task.handle)).toBe('retired/in_processing')
  })

  test('processor 先完成时不触发 onTimeout', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, number, 'timeout'>(ProcessorTimer({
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
    expect(con.getTaskStatus(task.handle)).toBe('done')
  })

  test('任务被提前 retire 时取消计时，不再触发 onTimeout', async () => {
    const gate = deferred()
    const onTimeout = vi.fn()

    const con = Conveyor<number, void, 'timeout' | 'outside'>(ProcessorTimer({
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

    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })

  test('processor 抛错时仍会取消计时', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, void, 'timeout'>(ProcessorTimer({
      time: 1000,
      onTimeout,
      async processor() {
        throw new Error('boom')
      },
    }))

    const task = con.send(1)
    expect((await task.getResult()).scene).toBe('processor_failure')

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  test('time 为 Infinity 表示不超时', async () => {
    const onTimeout = vi.fn()

    const con = Conveyor<number, number, 'timeout'>(ProcessorTimer({
      time: Infinity,
      onTimeout,
      async processor(payload) {
        return payload
      },
    }))

    const task = con.send(1)
    expect(await task.getResult()).toEqual({ scene: 'done', return_value: 1 })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  test('time 非法时在构造阶段抛错', () => {
    const processor = async (n: number) => n

    expect(() => ProcessorTimer({ time: -1, processor })).toThrow(RangeError)
    expect(() => ProcessorTimer({ time: 1.5, processor })).toThrow(TypeError)
    expect(() => ProcessorTimer({ time: NaN, processor })).toThrow(TypeError)
  })
})

describe('isTimeoutResult', () => {
  test('done 与普通 retire 都不算超时', async () => {
    const con = Conveyor<number, number>(async n => n)

    const done = con.send(1)
    const done_result = await done.getResult()
    expect(done_result.scene).toBe('done')
    expect(isTimeoutResult(done_result)).toBe(false)

    con.setCapacity(0)
    const retired = con.send(2)
    con.retireOne(retired.handle)
    const retired_result: ConveyorSendResult<number, never> = await retired.getResult()
    expect(retired_result).toEqual({
      scene: 'retired/in_waiting',
      cause: 'default',
    })
    expect(isTimeoutResult(retired_result)).toBe(false)
  })
})
