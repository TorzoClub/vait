import { type Brand } from './internal/utils'
import { Memory } from './memory'
import { OuterPromise } from './outer-promise'
import { Reference } from './ref'
import { Signal } from './signal'

export type TaskID = Brand<Symbol, 'TaskID'>

export type RetireCauseOf<C extends string> = C | 'default'

export type RetireResult =
  | { scene: 'not_found' }
  | { scene: 'retired' }
  | { scene: 'in_processing' }

export type TaskStatus =
  | 'waiting'
  | 'processing'
  | 'done'
  | 'failure'
  | 'retired/in_waiting'
  | 'retired/in_processing'

export type ConveyorState =
  | 'idle'
  | 'paused'
  | 'working/controlled'
  | 'working/swamped'
  | 'working/in_paused'

export type ConveyorSendResult<ProcessorReturn, C extends string> =
  | Readonly<{ scene: 'done', return_value: ProcessorReturn }>
  | Readonly<{ scene: 'overflow' }>
  | Readonly<{ scene: 'processor_failure', error: unknown }>
  | Readonly<{ scene: 'retired/in_waiting', cause: RetireCauseOf<C> }>
  | Readonly<{ scene: 'retired/in_processing', cause: RetireCauseOf<C> }>

export type Task<Payload> = Readonly<{
  id: TaskID
  payload: Payload
  status: TaskStatus
}>

export type SentTask<Result> = Readonly<{
  id: TaskID
  getResult(): Promise<Result>
}>

export type RetireSignal<C extends string> = Signal<C> & Readonly<{
  getCause(): C | undefined
}>

export type ProcessorOptions<C extends string> = Readonly<{
  id: TaskID
  retire_signal: RetireSignal<RetireCauseOf<C>>
}>

export type Processor<Payload, ProcessorReturn, C extends string> = (
  payload: Payload,
  options: ProcessorOptions<C>,
) => Promise<ProcessorReturn>

export type BacklogsSorter<Payload> = (
  current: readonly Task<Payload>[],
) => readonly Task<Payload>[]

export type ConveyorInstance<
  Payload,
  ProcessorReturn,
  C extends string = never,
> = Readonly<{
  setValve(n: number): void
  setBacklogsLimit(n: number): void
  getState(): ConveyorState

  send(payload: Payload): SentTask<ConveyorSendResult<ProcessorReturn, C>>

  getBacklogs(): Task<Payload>[]
  getProcessing(): Task<Payload>[]
  getTaskStatus(id: TaskID): TaskStatus

  retireOne(id: TaskID, opts?: { cause?: RetireCauseOf<C> }): RetireResult
  retireOneIgnoreProcessing(
    id: TaskID,
    opts?: { cause?: RetireCauseOf<C> },
  ): Exclude<RetireResult, { scene: 'in_processing' }>

  backlogsSorting(sorter: BacklogsSorter<Payload>): void
}>

export class ConveyorError extends Error {
  constructor(message: string, opts: { cause?: unknown } = {}) {
    super(message, opts)
    this.name = 'ConveyorError'
  }
}

const __overflow_result: Readonly<{ scene: 'overflow' }> = Object.freeze({ scene: 'overflow' })

type InternalTask<Payload, ProcessorReturn, C extends string> = Readonly<{
  id: TaskID
  payload: Payload
  status: TaskStatus
  retire_signal: RetireSignal<RetireCauseOf<C>>
  retire_cause: Reference<RetireCauseOf<C> | undefined>
  resolve_result: (result: ConveyorSendResult<ProcessorReturn, C>) => void
}>

function allocTaskID(): TaskID {
  return Symbol('Conveyor Task ID') as unknown as TaskID
}

function checkValve(n: number): void {
  if (n !== Infinity && !Number.isInteger(n)) {
    throw new TypeError('valve should be integer or Infinity')
  }
  if (n < 0) {
    throw new RangeError('valve should >= 0')
  }
}

function checkBacklogsLimit(n: number): void {
  if (n !== Infinity && !Number.isInteger(n)) {
    throw new TypeError('backlogs_limit should be integer or Infinity')
  }
  if (n < 0) {
    throw new RangeError('backlogs_limit should >= 0')
  }
}

function createRetireSignal<C extends string>(): {
  signal: RetireSignal<C>
  cause: Reference<C | undefined>
} {
  const cause = Reference<C | undefined>(undefined)
  const signal = Object.assign(Signal<C>(), {
    getCause: () => cause.get(),
  }) as RetireSignal<C>

  return { signal, cause }
}

function toView<Payload, ProcessorReturn, C extends string>(
  task: InternalTask<Payload, ProcessorReturn, C>,
): Task<Payload> {
  return Object.freeze({
    id: task.id,
    payload: task.payload,
    status: task.status,
  })
}

export function Conveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  processor: Processor<Payload, ProcessorReturn, C>,
): ConveyorInstance<Payload, ProcessorReturn, C> {
  const valve = Memory<number>(1, { checker: checkValve })
  const backlogs_limit = Memory<number>(Infinity, { checker: checkBacklogsLimit })

  const backlogs = Memory<TaskID[]>([])
  const processing_slots = new Set<TaskID>()
  const task_pool = new WeakMap<
    TaskID,
    InternalTask<Payload, ProcessorReturn, C>
  >()

  let is_sorting = false
  let is_starting = false
  let need_start = false

  function getTask(id: TaskID): InternalTask<Payload, ProcessorReturn, C> {
    const task = task_pool.get(id)
    if (task === undefined) {
      throw new ConveyorError(`Task not found: ${String(id)}`)
    } else {
      return task
    }
  }

  function toViews(ids: readonly TaskID[]): Task<Payload>[] {
    return ids.map(id => toView(getTask(id)))
  }

  // 状态是 InternalTask 中唯一需要变化的部分；通过替换 record 实现不可变更新，
  // backlogs / processing_slots 只保存 TaskID，不需要同步替换集合元素。
  function mutateTaskStatus(
    id: TaskID,
    status: TaskStatus,
  ): InternalTask<Payload, ProcessorReturn, C> {
    const task = getTask(id)
    const next: InternalTask<Payload, ProcessorReturn, C> = {
      ...task,
      status,
    }
    task_pool.set(id, next)
    return next
  }

  // backlogsSorting 的 sorter 执行期间只允许读操作；所有写方法都经过这里。
  function WithSorting<T>(fn: () => T): T {
    if (is_sorting) {
      throw new ConveyorError(
        'Cannot call Conveyor methods inside backlogsSorting',
      )
    }
    return fn()
  }

  function isSwamped(): boolean {
    return backlogs.get().length >= backlogs_limit.get()
  }

  function toState(): ConveyorState {
    const is_working = processing_slots.size > 0

    if (valve.get() === 0) {
      return is_working ? 'working/in_paused' : 'paused'
    } else if (is_working) {
      return isSwamped() ? 'working/swamped' : 'working/controlled'
    } else {
      return 'idle'
    }
  }

  function triggerRetireSignal(
    task: InternalTask<Payload, ProcessorReturn, C>,
    cause: RetireCauseOf<C>,
  ): void {
    task.retire_cause.mutate(cause)
    const result = task.retire_signal.trigger(cause)

    if (result.scene === 'has_error') {
      for (const error of result.errors) {
        console.warn('Conveyor retire_signal handler failed:', error)
      }
    }
  }

  function execProcessor(task: InternalTask<Payload, ProcessorReturn, C>): void {
    let promise: Promise<ProcessorReturn>

    try {
      promise = Promise.resolve(
        processor(task.payload, {
          id: task.id,
          retire_signal: task.retire_signal,
        }),
      )
    } catch (error) {
      promise = Promise.reject(error)
    }

    promise.then(
      return_value => {
        const current = task_pool.get(task.id)
        if (current === undefined || current.status !== 'processing') return
        const done_task = mutateTaskStatus(task.id, 'done')
        processing_slots.delete(task.id)
        done_task.resolve_result({ scene: 'done', return_value })
        startProcessing()
      },
      error => {
        const current = task_pool.get(task.id)
        if (current === undefined || current.status !== 'processing') return
        const failed_task = mutateTaskStatus(task.id, 'failure')
        processing_slots.delete(task.id)
        failed_task.resolve_result({ scene: 'processor_failure', error })
        startProcessing()
      },
    )
  }

  function startProcessing(): void {
    // processor 或 retire_signal handler 可能同步调用 send / setValve 等
    // 方法，导致 startProcessing 重入；把重入折叠回当前调度循环。
    if (is_starting) {
      need_start = true
    } else {
      is_starting = true
      try {
        do {
          need_start = false

          while (processing_slots.size < valve.get()) {
            const task_ids = backlogs.get()
            if (task_ids.length === 0) {
              return
            } else {
              const task_id = task_ids[0]
              backlogs.update(task_ids.slice(1))
              processing_slots.add(task_id)
              const task = mutateTaskStatus(task_id, 'processing')

              execProcessor(task)
            }
          }
        } while (need_start)
      } finally {
        is_starting = false
      }
    }
  }

  function retireWaiting(
    id: TaskID,
    cause: RetireCauseOf<C>,
  ): Exclude<RetireResult, { scene: 'in_processing' }> {
    const task = task_pool.get(id)
    if ((task === undefined) || (task.status !== 'waiting')) {
      return { scene: 'not_found' }
    } else {
      backlogs.update(backlogs.get().filter(task_id => task_id !== id))
      const retired_task = mutateTaskStatus(id, 'retired/in_waiting')
      retired_task.resolve_result({ scene: 'retired/in_waiting', cause })
      return { scene: 'retired' }
    }
  }

  function retireProcessing(
    id: TaskID,
    cause: RetireCauseOf<C>,
  ): RetireResult {
    const task = task_pool.get(id)
    if (task === undefined || task.status !== 'processing') {
      return { scene: 'not_found' }
    } else {
      // 先释放槽位，再触发 retire / resolve，保证中断处理器看到的是已释放状态。
      processing_slots.delete(id)
      const retired_task = mutateTaskStatus(id, 'retired/in_processing')
      triggerRetireSignal(retired_task, cause)
      retired_task.resolve_result({ scene: 'retired/in_processing', cause })
      startProcessing()
      return { scene: 'in_processing' }
    }
  }

  function resolveSorted(
    current_ids: readonly TaskID[],
    sorted_views: readonly Task<Payload>[],
  ): TaskID[] {
    if (sorted_views.length !== current_ids.length) {
      throw new ConveyorError(
        'backlogsSorting must return a permutation of current backlogs',
      )
    } else {
      const by_id = new Set(current_ids)
      const ordered: TaskID[] = []

      for (const view of sorted_views) {
        if (!by_id.has(view.id)) {
          throw new ConveyorError(
            'backlogsSorting must return a permutation of current backlogs',
          )
        } else {
          by_id.delete(view.id)
          ordered.push(view.id)
        }
      }
      return ordered
    }
  }

  function createTask(
    payload: Payload,
  ): {
    task: InternalTask<Payload, ProcessorReturn, C>
    sent: SentTask<ConveyorSendResult<ProcessorReturn, C>>
  } {
    const id = allocTaskID()
    const [resolve_result, , promise] = OuterPromise<
      ConveyorSendResult<ProcessorReturn, C>
    >()
    const retire_signal = createRetireSignal<RetireCauseOf<C>>()

    const task: InternalTask<Payload, ProcessorReturn, C> = {
      id,
      payload,
      status: 'waiting',
      retire_signal: retire_signal.signal,
      retire_cause: retire_signal.cause,
      resolve_result,
    }

    task_pool.set(id, task)

    return {
      task,
      sent: Object.freeze({
        id,
        getResult: () => promise,
      }),
    }
  }

  function overflowSentTask(): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
    // overflow 不会创建 record；返回的 id 只用于标识本次 SentTask。
    const id = allocTaskID()
    const promise = Promise.resolve(
      __overflow_result as ConveyorSendResult<ProcessorReturn, C>,
    )

    return Object.freeze({
      id,
      getResult: () => promise,
    })
  }

  return Object.freeze({
    setValve(n) {
      WithSorting(() => {
        valve.update(n)
        startProcessing()
      })
    },

    setBacklogsLimit(n) {
      WithSorting(() => {
        backlogs_limit.update(n)
      })
    },

    getState: toState,

    send(payload) {
      return WithSorting(() => {
        if (isSwamped()) {
          return overflowSentTask()
        } else {
          const { task, sent } = createTask(payload)
          backlogs.update([...backlogs.get(), task.id])
          startProcessing()
          return sent
        }
      })
    },

    getBacklogs: () => toViews(backlogs.get()),

    getProcessing: () => toViews([...processing_slots]),

    getTaskStatus(id) {
      return getTask(id).status
    },

    retireOneIgnoreProcessing(id, opts) {
      return WithSorting(() => (
        retireWaiting(id, opts?.cause ?? 'default')
      ))
    },

    retireOne(id, opts) {
      return WithSorting((): RetireResult => {
        const cause = opts?.cause ?? 'default'
        const result = retireWaiting(id, cause)
        if (result.scene !== 'not_found') {
          return result
        } else {
          return retireProcessing(id, cause)
        }
      })
    },

    // 一次性排序：只改变当前 waiting 队列的顺序，不保存 sorter，也不自动
    // 重排后续 send 的任务。需要保证优先级时先 setValve(0) 暂停再排序。
    backlogsSorting(sorter) {
      if (is_sorting) {
        throw new ConveyorError(
          'Cannot call Conveyor methods inside backlogsSorting',
        )
      } else {
        const current_ids = backlogs.get()
        if (current_ids.length !== 0) {
          const views = toViews(current_ids)
          let sorted_views: readonly Task<Payload>[]

          is_sorting = true
          try {
            sorted_views = sorter(views)
          } finally {
            is_sorting = false
          }

          const ordered_ids = resolveSorted(current_ids, sorted_views)
          // 拷贝后再写入，避免 sorter 保留返回数组并在之后修改它。
          backlogs.update(ordered_ids.slice())
        }
      }
    },
  })
}

// destroy 的组合替代：先暂停，再 retire 所有 waiting / processing 任务。
// 它不会让 Conveyor 进入不可发送状态；调用方需要自行丢弃引用。
export function cleanupConveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  cause: RetireCauseOf<C> = 'default',
): void {
  con.setValve(0)

  for (const task of con.getBacklogs()) {
    con.retireOne(task.id, { cause })
  }
  for (const task of con.getProcessing()) {
    con.retireOne(task.id, { cause })
  }
}
