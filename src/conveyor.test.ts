import {
  Conveyor,
  ConveyorError,
  type BacklogsSorter,
  type ConveyorInstance,
  type ConveyorSendResult,
  type RetireCauseOf,
  type RetireSignal,
  type SentTask,
  type TaskStatus,
  type Task,
  type TaskHandle,
} from './conveyor'
import { cleanupConveyor } from './conveyor-helpers'
import { nextMicrotask } from './next-microtask'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Conveyor v2', () => {
  test('send 返回 SentTask，getResult 幂等，完成后可查询状态', async () => {
    const con = Conveyor(async (n: number) => n * 2)
    const sent = con.send(2)

    expect(typeof sent.handle).toBe('object')
    expect(Object.isFrozen(sent)).toBe(true)
    expect(Object.isFrozen(con)).toBe(true)

    const first = sent.getResult()
    expect(sent.getResult()).toBe(first)
    expect(con.getResultByHandle(sent.handle)).toBe(first)
    expect(await first).toEqual({ scene: 'done', return_value: 4 })
    expect(con.getTaskStatus(sent.handle)).toBe('done')
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
  })

  test('TaskHandle 是对象，描述用于字符串表示，JSON 序列化抛错', async () => {
    const con = Conveyor(
      payload => `task ${payload}`,
      async (payload: string) => payload,
    )
    const sent = con.send('abc')

    expect(typeof sent.handle).toBe('object')
    expect(String(sent.handle)).toBe('ConveyorTask(desc=[[task abc]])')
    expect(Object.isFrozen(sent.handle)).toBe(true)
    expect(() => JSON.stringify(sent.handle)).toThrow(ConveyorError)
    expect(() => JSON.stringify(sent.handle)).toThrow('TaskHandle cannot be serialized')
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: 'abc' })
  })

  test('单参数 Conveyor 的 desc 是 N/A', async () => {
    const con = Conveyor(async () => {})
    const sent = con.send('abc')

    expect(String(sent.handle)).toBe('ConveyorTask(desc=[[N/A]])')
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: undefined })
  })

  test('capacity 限制并发，按 FIFO 取头', async () => {
    const gate = deferred()
    const order: number[] = []
    const con = Conveyor(async (n: number) => {
      order.push(n)
      if (n === 1) await gate.promise
      return n
    })

    con.setCapacity(1)
    const first = con.send(1)
    const second = con.send(2)
    const third = con.send(3)

    await nextMicrotask()
    expect(order).toEqual([1])
    expect(con.getProcessing().map(task => task.payload)).toEqual([1])
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2, 3])
    expect(con.getBacklogs().map(task => task.status)).toEqual(['waiting', 'waiting'])

    gate.resolve(undefined)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(await third.getResult()).toEqual({ scene: 'done', return_value: 3 })
    expect(order).toEqual([1, 2, 3])
  })

  test('scheduler pump 重入折叠：processor 内 send 不会死锁', async () => {
    let nested: SentTask<ConveyorSendResult<number, never>> | undefined

    const con = Conveyor(async (n: number) => {
      if (n === 1) {
        nested = con.send(2)
      }
      return n
    })
    con.setCapacity(1)

    const first = con.send(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(nested).toBeDefined()
    expect(await nested!.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
  })

  test('backlogs_limit 溢出返回 overflow，overflow handle 不可查询', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setCapacity(0)
    con.setBacklogsLimit(1)

    const first = con.send(1)
    const overflow = con.send(2)

    expect(overflow.getResult()).toBe(overflow.getResult())
    expect(await overflow.getResult()).toEqual({ scene: 'overflow' })
    expect(() => con.getTaskStatus(overflow.handle)).toThrow(ConveyorError)
    expect(() => con.getResultByHandle(overflow.handle)).toThrow(ConveyorError)
    expect(con.getBacklogs().map(task => task.payload)).toEqual([1])
    expect(con.getProcessing()).toEqual([])

    con.setCapacity(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('setCapacity / setBacklogsLimit 参数校验', () => {
    const con = Conveyor(async () => {})

    expect(() => con.setCapacity(-1)).toThrow(RangeError)
    expect(() => con.setCapacity(-1.5)).toThrow(RangeError)
    expect(() => con.setCapacity(-Infinity)).toThrow(RangeError)
    expect(() => con.setCapacity(1.5)).toThrow(RangeError)
    expect(() => con.setCapacity(NaN)).toThrow(RangeError)
    expect(() => con.setCapacity('1' as any)).toThrow(TypeError)
    expect(() => con.setCapacity(0)).not.toThrow()
    expect(() => con.setCapacity(Infinity)).not.toThrow()

    expect(() => con.setBacklogsLimit(-1)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit(-1.5)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit(-Infinity)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit(1.5)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit(NaN)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit('1' as any)).toThrow(TypeError)
    expect(() => con.setBacklogsLimit(0)).not.toThrow()
    expect(() => con.setBacklogsLimit(Infinity)).not.toThrow()
  })

  test('getState 覆盖 paused / controlled / swamped / in_paused', async () => {
    const gate = deferred()
    const con = Conveyor(async () => {
      await gate.promise
    })

    expect(con.getState()).toBe('idle')

    con.setCapacity(0)
    expect(con.getState()).toBe('paused')

    const sent = con.send(1)
    await nextMicrotask()
    expect(con.getState()).toBe('paused')

    con.setCapacity(1)
    await nextMicrotask()
    expect(con.getState()).toBe('working/controlled')

    con.setCapacity(0)
    expect(con.getState()).toBe('working/in_paused')

    con.setCapacity(1)
    con.setBacklogsLimit(0)
    expect(con.getState()).toBe('working/swamped')

    gate.resolve(undefined)
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: undefined })
    expect(con.getState()).toBe('idle')
  })

  test('retireOne waiting：默认 cause，processor 不执行', async () => {
    let calls = 0
    const con = Conveyor(async (n: number) => {
      calls += 1
      return n
    })
    con.setCapacity(0)

    const sent = con.send(1)
    expect(con.getTaskStatus(sent.handle)).toBe('waiting')
    expect(con.retireOne(sent.handle)).toEqual({ scene: 'retired' })
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'default',
    })
    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_waiting')
    expect(con.getBacklogs()).toEqual([])
    expect(calls).toBe(0)
    expect(con.retireOne(sent.handle)).toEqual({ scene: 'not_found' })
  })

  test('retireOne processing：释放槽位、触发 retire_signal、结果与 cause 正确', async () => {
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    let received_cause: string | undefined
    let cause_after = undefined as string | undefined

    const con = Conveyor<number, number, 'timeout' | 'outside'>(
      async (n, { retire_signal }) => {
        retire_signal.receive(cause => {
          received_cause = cause
        })
        started.resolve(undefined)
        await gate.promise
        cause_after = retire_signal.getCause()
        finished.resolve(undefined)
        return n
      },
    )
    con.setCapacity(1)

    const sent = con.send(1)
    await started.promise
    expect(con.getTaskStatus(sent.handle)).toBe('processing')

    expect(con.retireOne(sent.handle, { cause: 'timeout' })).toEqual({
      scene: 'in_processing',
    })
    expect(received_cause).toBe('timeout')
    expect(con.getProcessing()).toEqual([])
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })

    gate.resolve(undefined)
    await finished.promise
    expect(cause_after).toBe('timeout')
    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_processing')
  })

  test('RetireSignal.getCause 在晚订阅时仍保留 cause', async () => {
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    let cause_after: string | undefined
    let late_receive_called = false

    const con = Conveyor<number, number, 'timeout'>(
      async (n, { retire_signal }) => {
        started.resolve(undefined)
        await gate.promise
        cause_after = retire_signal.getCause()
        retire_signal.receive(() => {
          late_receive_called = true
        })
        finished.resolve(undefined)
        return n
      },
    )
    con.setCapacity(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.handle, { cause: 'timeout' })

    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'timeout',
    })

    gate.resolve(undefined)
    await finished.promise
    expect(cause_after).toBe('timeout')
    expect(late_receive_called).toBe(false)
  })

  test('retire_signal handler 抛错时 console.warn，结果仍结算', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    const error = new Error('retire handler failed')
    let handler_calls = 0

    const con = Conveyor(async (n: number, { retire_signal }) => {
      retire_signal.receive(() => {
        handler_calls += 1
        throw error
      })
      started.resolve(undefined)
      await gate.promise
      finished.resolve(undefined)
      return n
    })
    con.setCapacity(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.handle)

    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'default',
    })
    expect(warn).toHaveBeenCalledWith('Conveyor retire_signal handler failed:', error)
    expect(handler_calls).toBe(1)

    gate.resolve(undefined)
    await finished.promise
    await nextMicrotask()
    expect(handler_calls).toBe(1)
  })

  test('processor 在 retire 后才 reject，不覆盖 retired 结果', async () => {
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    const error = new Error('late failure')

    const con = Conveyor(async () => {
      started.resolve(undefined)
      await gate.promise
      finished.resolve(undefined)
      throw error
    })
    con.setCapacity(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.handle)
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'default',
    })

    gate.resolve(undefined)
    await finished.promise
    await nextMicrotask()

    expect(con.getTaskStatus(sent.handle)).toBe('retired/in_processing')
  })

  test('retireOneIgnoreProcessing 只处理 waiting', async () => {
    {
      const con = Conveyor(async (n: number) => n)
      con.setCapacity(0)
      const sent = con.send(1)
      expect(con.retireOneIgnoreProcessing(sent.handle)).toEqual({ scene: 'retired' })
      expect(await sent.getResult()).toEqual({
        scene: 'retired/in_waiting',
        cause: 'default',
      })
    }

    {
      const started = deferred()
      const gate = deferred()
      const con = Conveyor(async (n: number) => {
        started.resolve(undefined)
        await gate.promise
        return n
      })
      con.setCapacity(1)
      const sent = con.send(1)
      await started.promise

      expect(con.retireOneIgnoreProcessing(sent.handle)).toEqual({ scene: 'not_found' })
      expect(con.getTaskStatus(sent.handle)).toBe('processing')
      expect(con.retireOne(sent.handle)).toEqual({ scene: 'in_processing' })
      expect(await sent.getResult()).toEqual({
        scene: 'retired/in_processing',
        cause: 'default',
      })

      gate.resolve(undefined)
    }
  })

  test('cleanupConveyor 清理 waiting 与 processing，且可重复调用', async () => {
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    const con = Conveyor<number, number, 'shutdown'>(
      async (n, { retire_signal }) => {
        if (n === 1) {
          retire_signal.receive(() => {})
          started.resolve(undefined)
          await gate.promise
          finished.resolve(undefined)
        }
        return n
      },
    )
    con.setCapacity(1)

    const first = con.send(1)
    await started.promise
    const second = con.send(2)

    cleanupConveyor(con, 'shutdown')

    expect(await first.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'shutdown',
    })
    expect(await second.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'shutdown',
    })
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
    expect(con.getState()).toBe('paused')
    expect(con.getTaskStatus(first.handle)).toBe('retired/in_processing')
    expect(con.getTaskStatus(second.handle)).toBe('retired/in_waiting')

    expect(() => cleanupConveyor(con, 'shutdown')).not.toThrow()

    gate.resolve(undefined)
    await finished.promise
  })

  test('backlogsSorting 直接改变 getBacklogs 顺序，且不自动启动', async () => {
    const order: number[] = []
    const con = Conveyor(async (n: number) => {
      order.push(n)
      return n
    })
    con.setCapacity(0)

    const first = con.send(1)
    const second = con.send(2)
    const third = con.send(3)

    con.backlogsSorting(current => (
      [...current].sort((a, b) => (b.payload as number) - (a.payload as number))
    ))

    expect(con.getBacklogs().map(task => task.payload)).toEqual([3, 2, 1])
    expect(order).toEqual([])
    expect(con.getState()).toBe('paused')

    con.setCapacity(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(await third.getResult()).toEqual({ scene: 'done', return_value: 3 })
    expect(order).toEqual([3, 2, 1])
  })

  test('backlogsSorting 非法排列同步抛错，且不改变顺序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setCapacity(0)
    const first = con.send(1)
    const second = con.send(2)
    const before = con.getBacklogs().map(task => task.payload)
    const current = con.getBacklogs()
    const foreign: Task<number> = {
      handle: {} as TaskHandle,
      payload: 99,
      status: 'waiting',
    }

    expect(() => con.backlogsSorting(() => current.slice(0, 1))).toThrow(ConveyorError)
    expect(() => con.backlogsSorting(() => [current[0], current[0]])).toThrow(ConveyorError)
    expect(() => con.backlogsSorting(() => [foreign, current[0]])).toThrow(ConveyorError)
    expect(() => con.backlogsSorting(() => {
      throw new Error('sorter failed')
    })).toThrow('sorter failed')

    expect(con.getBacklogs().map(task => task.payload)).toEqual(before)

    con.backlogsSorting(current => [...current].reverse())
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2, 1])

    con.setCapacity(1)
    await Promise.all([first.getResult(), second.getResult()])
  })

  test('backlogsSorting 内允许读方法，拒绝写方法与嵌套排序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setCapacity(0)
    const first = con.send(1)
    const second = con.send(2)
    const current = con.getBacklogs()

    con.backlogsSorting(tasks => {
      expect(con.getBacklogs().map(task => task.payload)).toEqual([1, 2])
      expect(con.getProcessing()).toEqual([])
      expect(con.getTaskStatus(tasks[0].handle)).toBe('waiting')
      expect(con.getState()).toBe('paused')
      return tasks
    })

    const attempts: Array<() => void> = [
      () => { con.send(3) },
      () => { con.setCapacity(1) },
      () => { con.setBacklogsLimit(3) },
      () => { con.retireOne(current[0].handle) },
      () => { con.retireOneIgnoreProcessing(current[0].handle) },
      () => { con.backlogsSorting(tasks => tasks) },
    ]

    for (const attempt of attempts) {
      expect(() => con.backlogsSorting(tasks => {
        attempt()
        return tasks
      })).toThrow(ConveyorError)
    }

    expect(con.getBacklogs().map(task => task.payload)).toEqual([1, 2])
    con.setCapacity(1)
    await Promise.all([first.getResult(), second.getResult()])
  })

  test('排序后新 send 追加尾部；sorter 返回数组后续修改不影响内部顺序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setCapacity(0)
    const first = con.send(1)
    const second = con.send(2)
    let kept: Task<number>[] = []

    con.backlogsSorting(current => {
      kept = [...current].reverse()
      return kept
    })
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2, 1])

    kept.reverse()
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2, 1])

    const third = con.send(3)
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2, 1, 3])

    con.setCapacity(1)
    await Promise.all([
      first.getResult(),
      second.getResult(),
      third.getResult(),
    ])
  })

  test('空 backlogs 调用 backlogsSorting 不执行 sorter', () => {
    const con = Conveyor(async () => {})
    let called = false

    con.backlogsSorting(() => {
      called = true
      return []
    })

    expect(called).toBe(false)
  })

  test('processor 失败转为 processor_failure，后续任务仍可执行', async () => {
    const error = new Error('processor failed')
    const con = Conveyor(async (n: number) => {
      if (n === 1) throw error
      return n
    })
    con.setCapacity(1)

    const first = con.send(1)
    const second = con.send(2)

    expect(await first.getResult()).toEqual({
      scene: 'processor_failure',
      error,
    })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(con.getTaskStatus(first.handle)).toBe('failure')
    expect(con.getTaskStatus(second.handle)).toBe('done')
  })

  test('processor 同步抛错也转为 processor_failure', async () => {
    const error = new Error('sync failure')
    const con = Conveyor<number, void>(() => {
      throw error
    })
    const sent = con.send(1)

    expect(await sent.getResult()).toEqual({
      scene: 'processor_failure',
      error,
    })
    expect(con.getTaskStatus(sent.handle)).toBe('failure')
  })

  test('未知 task handle 查询抛 ConveyorError', () => {
    const con = Conveyor(async (n: number) => n)
    expect(() => con.getTaskStatus({} as TaskHandle)).toThrow(ConveyorError)
    expect(() => con.getResultByHandle({} as TaskHandle)).toThrow(ConveyorError)
  })

  test('自定义 RetireCause 的类型贯穿结果、信号与 retireOne', async () => {
    const cause_default: RetireCauseOf<'timeout'> = 'default'
    const cause_custom: RetireCauseOf<'timeout'> = 'timeout'
    const sorter: BacklogsSorter<number> = current => current

    let signal_ref: RetireSignal<RetireCauseOf<'timeout'>> | undefined
    const con: ConveyorInstance<number, number, 'timeout'> = Conveyor<
      number,
      number,
      'timeout'
    >(async (n, { retire_signal }) => {
      signal_ref = retire_signal
      return n
    })

    expect(cause_default).toBe('default')
    expect(cause_custom).toBe('timeout')
    expect(sorter([])).toEqual([])

    con.setCapacity(0)
    const sent: SentTask<ConveyorSendResult<number, 'timeout'>> = con.send(1)

    expect(con.retireOne(sent.handle, { cause: 'timeout' })).toEqual({ scene: 'retired' })
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })

    con.setCapacity(1)
    const running = con.send(2)
    await nextMicrotask()
    expect(signal_ref).toBeTypeOf('object')
    expect(await running.getResult()).toEqual({ scene: 'done', return_value: 2 })
  })
  test('processor 可通过 getResultByHandle 读取自身结果', async () => {
    let seen_result: Promise<ConveyorSendResult<unknown, never>> | undefined
    const con = Conveyor(async (n: number, { handle, getResultByHandle }) => {
      seen_result = getResultByHandle(handle)
      return n
    })

    const sent = con.send(1)
    expect(seen_result).toBe(sent.getResult())
    expect(await sent.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('processor 收到相同 handle，初始 retire_signal 没有 cause', async () => {
    let seen_handle: TaskHandle | undefined
    let initial_cause: string | undefined = 'unset'

    const con = Conveyor(async (n: number, { handle, retire_signal }) => {
      seen_handle = handle
      initial_cause = retire_signal.getCause()
      return n
    })
    const sent = con.send(1)
    await sent.getResult()

    expect(seen_handle).toBe(sent.handle)
    expect(initial_cause).toBeUndefined()
  })

  test('默认 capacity 为 1，backlogs 默认可无限排队', async () => {
    const gate = deferred()
    const con = Conveyor(async () => {
      await gate.promise
    })

    const tasks = Array.from({ length: 5 }, () => con.send(1))
    await nextMicrotask()

    expect(con.getProcessing()).toHaveLength(1)
    expect(con.getBacklogs()).toHaveLength(4)

    gate.resolve(undefined)
    await Promise.all(tasks.map(sent => sent.getResult()))
  })

  test('capacity 限制并发峰值', async () => {
    const gate = deferred()
    let active = 0
    let max_active = 0

    const con = Conveyor(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      await gate.promise
      active -= 1
    })
    con.setCapacity(2)

    const tasks = Array.from({ length: 4 }, () => con.send(1))
    await nextMicrotask()

    expect(active).toBe(2)
    expect(max_active).toBe(2)

    gate.resolve(undefined)
    await Promise.all(tasks.map(sent => sent.getResult()))
    expect(max_active).toBe(2)
  })

  test('setCapacity(Infinity) 立即启动全部积压任务', async () => {
    const gate = deferred()
    let active = 0
    let max_active = 0

    const con = Conveyor(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      await gate.promise
      active -= 1
    })
    con.setCapacity(0)

    const tasks = Array.from({ length: 5 }, () => con.send(1))
    con.setCapacity(Infinity)
    await nextMicrotask()

    expect(active).toBe(5)
    expect(max_active).toBe(5)

    gate.resolve(undefined)
    await Promise.all(tasks.map(sent => sent.getResult()))
    expect(max_active).toBe(5)
  })

  test('运行中扩容补位，缩容不打断执行中任务', async () => {
    const gates = Array.from({ length: 4 }, () => deferred())
    const started: number[] = []

    const con = Conveyor(async (n: number) => {
      started.push(n)
      await gates[n - 1].promise
      return n
    })

    con.setCapacity(1)
    const tasks = [1, 2, 3, 4].map(n => con.send(n))
    await nextMicrotask()
    expect(started).toEqual([1])

    con.setCapacity(3)
    expect(started).toEqual([1, 2, 3])

    con.setCapacity(1)
    expect(started).toEqual([1, 2, 3])

    gates[0].resolve(undefined)
    await tasks[0].getResult()
    expect(started).toEqual([1, 2, 3])

    gates[1].resolve(undefined)
    await tasks[1].getResult()
    expect(started).toEqual([1, 2, 3])

    gates[2].resolve(undefined)
    await tasks[2].getResult()
    expect(started).toEqual([1, 2, 3, 4])

    gates[3].resolve(undefined)
    expect(await tasks[3].getResult()).toEqual({ scene: 'done', return_value: 4 })
  })

  test('retire processing 先释放工位并同步补位，retire_signal 看到已 retired', async () => {
    const started = deferred()
    const gate = deferred()
    const finished = deferred()
    let seen_processing: number[] | undefined
    let seen_status: TaskStatus | undefined

    const con = Conveyor(async (n: number, { handle, retire_signal }) => {
      if (n === 1) {
        retire_signal.receive(() => {
          seen_processing = con.getProcessing().map(task => task.payload)
          seen_status = con.getTaskStatus(handle)
        })
        started.resolve(undefined)
        await gate.promise
        finished.resolve(undefined)
      }
      return n
    })
    con.setCapacity(1)

    const first = con.send(1)
    await started.promise
    const second = con.send(2)

    expect(con.retireOne(first.handle)).toEqual({ scene: 'in_processing' })
    expect(seen_processing).toEqual([])
    expect(seen_status).toBe('retired/in_processing')
    expect(con.getProcessing().map(task => task.payload)).toEqual([2])
    expect(await first.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'default',
    })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })

    gate.resolve(undefined)
    await finished.promise
  })

  test('有任务处理中时排序只影响 waiting，槽位释放后按新顺序启动', async () => {
    const gate = deferred()
    const started: number[] = []

    const con = Conveyor(async (n: number) => {
      started.push(n)
      if (n === 1) await gate.promise
      return n
    })
    con.setCapacity(1)

    const first = con.send(1)
    await nextMicrotask()
    const second = con.send(2)
    const third = con.send(3)

    con.backlogsSorting(current => [...current].reverse())

    expect(con.getProcessing().map(task => task.payload)).toEqual([1])
    expect(con.getBacklogs().map(task => task.payload)).toEqual([3, 2])

    gate.resolve(undefined)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(await third.getResult()).toEqual({ scene: 'done', return_value: 3 })
    expect(started).toEqual([1, 3, 2])
  })

  test('cleanupConveyor 默认 cause，空实例可调用，之后 send 仍会排队', async () => {
    const con = Conveyor(async (n: number) => n)

    cleanupConveyor(con)
    expect(con.getState()).toBe('paused')

    con.setCapacity(0)
    const waiting = con.send(1)
    cleanupConveyor(con)
    expect(await waiting.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'default',
    })
    expect(con.getState()).toBe('paused')

    const future = con.send(2)
    expect(con.getTaskStatus(future.handle)).toBe('waiting')

    con.setCapacity(1)
    expect(await future.getResult()).toEqual({ scene: 'done', return_value: 2 })
  })

  test('retireOne 对未知与终态任务返回 not_found', async () => {
    const con = Conveyor(async (n: number) => n)
    const unknown = {} as TaskHandle

    expect(con.retireOne(unknown)).toEqual({ scene: 'not_found' })
    expect(con.retireOneIgnoreProcessing(unknown)).toEqual({ scene: 'not_found' })

    con.setCapacity(1)
    const sent = con.send(1)
    await sent.getResult()

    expect(con.retireOne(sent.handle)).toEqual({ scene: 'not_found' })
    expect(con.retireOneIgnoreProcessing(sent.handle)).toEqual({ scene: 'not_found' })
  })

  test('backlogs_limit 只统计 waiting，processing 不占积压名额', async () => {
    const gate = deferred()
    const con = Conveyor(async (n: number) => {
      if (n === 1) await gate.promise
      return n
    })
    con.setCapacity(1)
    con.setBacklogsLimit(1)

    const first = con.send(1)
    await nextMicrotask()
    const second = con.send(2)
    const overflow = con.send(3)

    expect(await overflow.getResult()).toEqual({ scene: 'overflow' })
    expect(con.getBacklogs().map(task => task.payload)).toEqual([2])
    expect(con.getState()).toBe('working/swamped')

    gate.resolve(undefined)
    await first.getResult()
    await second.getResult()
  })

  test('capacity 3 下 50 个任务按 send 顺序出队并全部完成', async () => {
    const started: number[] = []
    const con = Conveyor(async (n: number) => {
      started.push(n)
      return n
    })
    con.setCapacity(3)

    const tasks = Array.from({ length: 50 }, (_, i) => con.send(i))
    const results = await Promise.all(tasks.map(sent => sent.getResult()))

    expect(started).toEqual(Array.from({ length: 50 }, (_, i) => i))
    expect(results).toEqual(
      Array.from({ length: 50 }, (_, i) => ({ scene: 'done', return_value: i })),
    )
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
    expect(con.getState()).toBe('idle')
  })

  test('processor 内同步 setCapacity + send 的重入不会超发', async () => {
    const gate = deferred()
    const started: number[] = []
    const nested: Array<SentTask<ConveyorSendResult<void, never>>> = []
    let active = 0
    let max_active = 0

    const con = Conveyor<number, void>(async (n) => {
      started.push(n)
      active += 1
      max_active = Math.max(max_active, active)

      if (n === 1) {
        con.setCapacity(2)
        nested.push(con.send(2))
        nested.push(con.send(3))
      }

      await gate.promise
      active -= 1
    })
    con.setCapacity(1)

    const first = con.send(1)
    expect(started).toEqual([1, 2])
    expect(con.getProcessing().map(task => task.payload)).toEqual([1, 2])
    expect(con.getBacklogs().map(task => task.payload)).toEqual([3])

    gate.resolve(undefined)
    await first.getResult()
    await Promise.all(nested.map(sent => sent.getResult()))

    expect(started).toEqual([1, 2, 3])
    expect(max_active).toBe(2)
  })

  test('send 返回前同步启动 processor', async () => {
    const called: number[] = []
    const con = Conveyor(async (n: number) => {
      called.push(n)
      return n
    })

    const sent = con.send(1)
    expect(called).toEqual([1])
    expect(con.getProcessing().map(task => task.payload)).toEqual([1])

    await sent.getResult()
  })

  test('Task 视图冻结，查询数组是副本', async () => {
    const gate = deferred()
    const con = Conveyor(async () => {
      await gate.promise
    })
    con.setCapacity(0)

    const sent = con.send(1)
    const backlogs = con.getBacklogs()

    expect(backlogs).toHaveLength(1)
    expect(Object.isFrozen(backlogs[0])).toBe(true)

    backlogs.pop()
    expect(con.getBacklogs()).toHaveLength(1)
    expect(con.getBacklogs()[0].status).toBe('waiting')

    con.setCapacity(1)
    gate.resolve(undefined)
    await sent.getResult()
  })

})
