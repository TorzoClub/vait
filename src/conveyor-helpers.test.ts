import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  Conveyor,
  type ConveyorSendResult,
} from './conveyor'
import {
  isTimeoutResult,
  retireAfterTimeout,
  sendWithTimeout,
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

describe('retireAfterTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('waiting 阶段超时：retire 成 retired/in_waiting 并携带 timeout', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const sent = con.send(1)
    const timeout = retireAfterTimeout(con, sent, 1000)

    expect(con.getTaskStatus(sent.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(999)
    expect(timeout.isTimedOut()).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(timeout.isTimedOut()).toBe(true)

    const result = await sent.getResult()
    expect(result).toEqual({
      scene: 'retired/in_waiting',
      cause: TIMEOUT_RETIRE_CAUSE,
    })
    expect(isTimeoutResult(result)).toBe(true)
    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_waiting')
  })

  test('processing 阶段超时：retire 成 retired/in_processing，processor 继续运行', async () => {
    const gate = deferred()
    let finished = false

    const con = Conveyor<number, void, 'timeout'>(async () => {
      await gate.promise
      finished = true
    })

    const sent = con.send(1)
    const timeout = retireAfterTimeout(con, sent, 100)

    expect(con.getTaskStatus(sent.handle)).toBe('processing')

    await vi.advanceTimersByTimeAsync(100)
    expect(timeout.isTimedOut()).toBe(true)
    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_processing')

    const result = await sent.getResult()
    expect(result).toEqual({
      scene: 'retired/in_processing',
      cause: TIMEOUT_RETIRE_CAUSE,
    })
    expect(isTimeoutResult(result)).toBe(true)

    // processor 不受超时影响，仍会跑完；结果不再改变状态
    expect(finished).toBe(false)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(finished).toBe(true)
    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_processing')
  })

  test('任务先结算时取消计时，不会误触发超时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)

    const sent = con.send(1)
    await sent.getResult()

    const timeout = retireAfterTimeout(con, sent, 1000)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(timeout.isTimedOut()).toBe(false)
    expect(con.getTaskStatus(sent.handle)).toBe('done')
  })

  test('cancel 之后不再触发超时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const sent = con.send(1)
    const timeout = retireAfterTimeout(con, sent, 1000)
    timeout.cancel()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(timeout.isTimedOut()).toBe(false)
    expect(con.getTaskStatus(sent.handle)).toBe('waiting')
    // 再次 cancel 无副作用
    expect(() => timeout.cancel()).not.toThrow()
  })

  test('ms 为 Infinity 表示不设置超时', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const sent = con.send(1)
    const timeout = retireAfterTimeout(con, sent, Infinity)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(timeout.isTimedOut()).toBe(false)
    expect(con.getTaskStatus(sent.handle)).toBe('waiting')

    con.setCapacity(1)
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('ms 非法时同步抛错', () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)
    const sent = con.send(1)

    expect(() => retireAfterTimeout(con, sent, -1)).toThrow(RangeError)
    expect(() => retireAfterTimeout(con, sent, 1.5)).toThrow(TypeError)
    expect(() => retireAfterTimeout(con, sent, NaN)).toThrow(TypeError)

    con.setCapacity(1)
  })

  test('支持自定义 cause 的 Conveyor 联合类型', async () => {
    const con = Conveyor<number, number, 'timeout' | 'outside'>(async n => n)

    const sent = con.send(1)
    const timeout = retireAfterTimeout(con, sent, 100)
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: 1 })

    await vi.advanceTimersByTimeAsync(100)
    expect(timeout.isTimedOut()).toBe(false)
  })
})

describe('sendWithTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('返回 sent 与 timeout 控制器', async () => {
    const con = Conveyor<number, number, 'timeout'>(async n => n)
    con.setCapacity(0)

    const { sent, timeout } = sendWithTimeout(con, 1, 500)
    expect(con.getTaskStatus(sent.handle)).toBe('waiting')

    await vi.advanceTimersByTimeAsync(500)
    expect(timeout.isTimedOut()).toBe(true)
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: TIMEOUT_RETIRE_CAUSE,
    })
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
