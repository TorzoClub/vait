import {
  cleanupConveyor,
  Conveyor,
  ConveyorError,
  type BacklogsSorter,
  type ConveyorInstance,
  type ConveyorSendResult,
  type RetireCauseOf,
  type RetireSignal,
  type SentTask,
  type Task,
  type TaskID,
} from './conveyorv2'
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

    expect(typeof sent.id).toBe('symbol')
    expect(Object.isFrozen(sent)).toBe(true)
    expect(Object.isFrozen(con)).toBe(true)

    const first = sent.getResult()
    expect(sent.getResult()).toBe(first)
    expect(await first).toEqual({ scene: 'done', return_value: 4 })
    expect(con.getTaskStatus(sent.id)).toBe('done')
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
  })

  test('valve 限制并发，按 FIFO 取头', async () => {
    const gate = deferred()
    const order: number[] = []
    const con = Conveyor(async (n: number) => {
      order.push(n)
      if (n === 1) await gate.promise
      return n
    })

    con.setValve(1)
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

  test('startProcessing 重入折叠：processor 内 send 不会死锁', async () => {
    let nested: SentTask<ConveyorSendResult<number, never>> | undefined

    const con = Conveyor(async (n: number) => {
      if (n === 1) {
        nested = con.send(2)
      }
      return n
    })
    con.setValve(1)

    const first = con.send(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(nested).toBeDefined()
    expect(await nested!.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(con.getBacklogs()).toEqual([])
    expect(con.getProcessing()).toEqual([])
  })

  test('backlogs_limit 溢出返回 overflow，overflow id 不可查询', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setValve(0)
    con.setBacklogsLimit(1)

    const first = con.send(1)
    const overflow = con.send(2)

    expect(overflow.getResult()).toBe(overflow.getResult())
    expect(await overflow.getResult()).toEqual({ scene: 'overflow' })
    expect(() => con.getTaskStatus(overflow.id)).toThrow(ConveyorError)
    expect(con.getBacklogs().map(task => task.payload)).toEqual([1])
    expect(con.getProcessing()).toEqual([])

    con.setValve(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
  })

  test('setValve / setBacklogsLimit 参数校验', () => {
    const con = Conveyor(async () => {})

    expect(() => con.setValve(-1)).toThrow(RangeError)
    expect(() => con.setValve(-Infinity)).toThrow(TypeError)
    expect(() => con.setValve(1.5)).toThrow(TypeError)
    expect(() => con.setValve(NaN)).toThrow(TypeError)
    expect(() => con.setValve(0)).not.toThrow()
    expect(() => con.setValve(Infinity)).not.toThrow()

    expect(() => con.setBacklogsLimit(-1)).toThrow(RangeError)
    expect(() => con.setBacklogsLimit(-Infinity)).toThrow(TypeError)
    expect(() => con.setBacklogsLimit(1.5)).toThrow(TypeError)
    expect(() => con.setBacklogsLimit(NaN)).toThrow(TypeError)
    expect(() => con.setBacklogsLimit(0)).not.toThrow()
    expect(() => con.setBacklogsLimit(Infinity)).not.toThrow()
  })

  test('getState 覆盖 paused / controlled / swamped / in_paused', async () => {
    const gate = deferred()
    const con = Conveyor(async () => {
      await gate.promise
    })

    expect(con.getState()).toBe('idle')

    con.setValve(0)
    expect(con.getState()).toBe('paused')

    const sent = con.send(1)
    await nextMicrotask()
    expect(con.getState()).toBe('paused')

    con.setValve(1)
    await nextMicrotask()
    expect(con.getState()).toBe('working/controlled')

    con.setValve(0)
    expect(con.getState()).toBe('working/in_paused')

    con.setValve(1)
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
    con.setValve(0)

    const sent = con.send(1)
    expect(con.getTaskStatus(sent.id)).toBe('waiting')
    expect(con.retireOne(sent.id)).toEqual({ scene: 'retired' })
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'default',
    })
    expect(con.getTaskStatus(sent.id)).toBe('retired/in_waiting')
    expect(con.getBacklogs()).toEqual([])
    expect(calls).toBe(0)
    expect(con.retireOne(sent.id)).toEqual({ scene: 'not_found' })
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
    con.setValve(1)

    const sent = con.send(1)
    await started.promise
    expect(con.getTaskStatus(sent.id)).toBe('processing')

    expect(con.retireOne(sent.id, { cause: 'timeout' })).toEqual({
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
    expect(con.getTaskStatus(sent.id)).toBe('retired/in_processing')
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
    con.setValve(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.id, { cause: 'timeout' })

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

    const con = Conveyor(async (n: number, { retire_signal }) => {
      retire_signal.receive(() => {
        throw error
      })
      started.resolve(undefined)
      await gate.promise
      finished.resolve(undefined)
      return n
    })
    con.setValve(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.id)

    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'default',
    })
    expect(warn).toHaveBeenCalledWith('Conveyor retire_signal handler failed:', error)

    gate.resolve(undefined)
    await finished.promise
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
    con.setValve(1)

    const sent = con.send(1)
    await started.promise
    con.retireOne(sent.id)
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_processing',
      cause: 'default',
    })

    gate.resolve(undefined)
    await finished.promise
    await nextMicrotask()

    expect(con.getTaskStatus(sent.id)).toBe('retired/in_processing')
  })

  test('retireOneIgnoreProcessing 只处理 waiting', async () => {
    {
      const con = Conveyor(async (n: number) => n)
      con.setValve(0)
      const sent = con.send(1)
      expect(con.retireOneIgnoreProcessing(sent.id)).toEqual({ scene: 'retired' })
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
      con.setValve(1)
      const sent = con.send(1)
      await started.promise

      expect(con.retireOneIgnoreProcessing(sent.id)).toEqual({ scene: 'not_found' })
      expect(con.getTaskStatus(sent.id)).toBe('processing')
      expect(con.retireOne(sent.id)).toEqual({ scene: 'in_processing' })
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
    con.setValve(1)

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
    expect(con.getTaskStatus(first.id)).toBe('retired/in_processing')
    expect(con.getTaskStatus(second.id)).toBe('retired/in_waiting')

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
    con.setValve(0)

    const first = con.send(1)
    const second = con.send(2)
    const third = con.send(3)

    con.backlogsSorting(current => (
      [...current].sort((a, b) => (b.payload as number) - (a.payload as number))
    ))

    expect(con.getBacklogs().map(task => task.payload)).toEqual([3, 2, 1])
    expect(order).toEqual([])
    expect(con.getState()).toBe('paused')

    con.setValve(1)
    expect(await first.getResult()).toEqual({ scene: 'done', return_value: 1 })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(await third.getResult()).toEqual({ scene: 'done', return_value: 3 })
    expect(order).toEqual([3, 2, 1])
  })

  test('backlogsSorting 非法排列同步抛错，且不改变顺序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setValve(0)
    const first = con.send(1)
    const second = con.send(2)
    const before = con.getBacklogs().map(task => task.payload)
    const current = con.getBacklogs()
    const foreign: Task<number> = {
      id: Symbol('foreign') as unknown as TaskID,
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

    con.setValve(1)
    await Promise.all([first.getResult(), second.getResult()])
  })

  test('backlogsSorting 内允许读方法，拒绝写方法与嵌套排序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setValve(0)
    const first = con.send(1)
    const second = con.send(2)
    const current = con.getBacklogs()

    con.backlogsSorting(tasks => {
      expect(con.getBacklogs().map(task => task.payload)).toEqual([1, 2])
      expect(con.getProcessing()).toEqual([])
      expect(con.getTaskStatus(tasks[0].id)).toBe('waiting')
      expect(con.getState()).toBe('paused')
      return tasks
    })

    const attempts: Array<() => void> = [
      () => { con.send(3) },
      () => { con.setValve(1) },
      () => { con.setBacklogsLimit(3) },
      () => { con.retireOne(current[0].id) },
      () => { con.retireOneIgnoreProcessing(current[0].id) },
      () => { con.backlogsSorting(tasks => tasks) },
    ]

    for (const attempt of attempts) {
      expect(() => con.backlogsSorting(tasks => {
        attempt()
        return tasks
      })).toThrow(ConveyorError)
    }

    expect(con.getBacklogs().map(task => task.payload)).toEqual([1, 2])
    con.setValve(1)
    await Promise.all([first.getResult(), second.getResult()])
  })

  test('排序后新 send 追加尾部；sorter 返回数组后续修改不影响内部顺序', async () => {
    const con = Conveyor(async (n: number) => n)
    con.setValve(0)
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

    con.setValve(1)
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
    con.setValve(1)

    const first = con.send(1)
    const second = con.send(2)

    expect(await first.getResult()).toEqual({
      scene: 'processor_failure',
      error,
    })
    expect(await second.getResult()).toEqual({ scene: 'done', return_value: 2 })
    expect(con.getTaskStatus(first.id)).toBe('failure')
    expect(con.getTaskStatus(second.id)).toBe('done')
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
    expect(con.getTaskStatus(sent.id)).toBe('failure')
  })

  test('未知 task id 查询抛 ConveyorError', () => {
    const con = Conveyor(async (n: number) => n)
    expect(() => con.getTaskStatus(Symbol('unknown') as unknown as TaskID)).toThrow(ConveyorError)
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

    con.setValve(0)
    const sent: SentTask<ConveyorSendResult<number, 'timeout'>> = con.send(1)

    expect(con.retireOne(sent.id, { cause: 'timeout' })).toEqual({ scene: 'retired' })
    expect(await sent.getResult()).toEqual({
      scene: 'retired/in_waiting',
      cause: 'timeout',
    })

    con.setValve(1)
    const running = con.send(2)
    await nextMicrotask()
    expect(signal_ref).toBeTypeOf('object')
    expect(await running.getResult()).toEqual({ scene: 'done', return_value: 2 })
  })
})
