import {
  D_CONVEYOR_BACKLOGS_LIMIT,
  D_CONVEYOR_CAPACITY,
  D_CONVEYOR_RETIRE_CAUSE,
} from './internal/defaults'
import { CheckNonNegativeLimit } from './internal/utils'
import { Memory } from './memory'
import { OuterPromise } from './outer-promise'
import { Reference } from './ref'
import { Signal } from './signal'
import { TaskScheduler, type TaskQueue } from './internal/task-scheduler'

const TASK_HANDLE_BRAND: unique symbol = Symbol('vait.TaskHandle')

export type TaskHandle = Readonly<{
  toString(): string
  toJSON(): never
  readonly [TASK_HANDLE_BRAND]: true
}>

export type RetireCauseOf<C extends string> = C | 'default'

export type RetireResult =
  | { scene: 'not_found' }
  | { scene: 'retired' }
  | { scene: 'in_processing' }

/** `retireThis` 的参数：可以只给 cause，也可以传 `{ cause }`。 */
export type RetireThisOptions<C extends string> = Readonly<{
  cause?: RetireCauseOf<C>
}>

/** 退役当前任务；由 Conveyor 注入给 processor，等价于对自身调用 `retireOne`。 */
export type RetireThis<C extends string> = (
  opts?: RetireThisOptions<C> | RetireCauseOf<C>,
) => RetireResult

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
  handle: TaskHandle
  payload: Payload
  status: TaskStatus
}>

export type SentTask<Result> = Readonly<{
  handle: TaskHandle
  getResult(): Promise<Result>
}>

export type RetireSignal<C extends string> = Signal<C> & Readonly<{
  getCause(): C | undefined
}>

export type ProcessorOptions<
  Payload,
  C extends string,
> = Readonly<{
  handle: TaskHandle
  retire_signal: RetireSignal<RetireCauseOf<C>>
  retireThis: RetireThis<C>
  getResultByHandle(
    handle: TaskHandle,
  ): Promise<ConveyorSendResult<unknown, C>>
}>

export type Processor<Payload, ProcessorReturn, C extends string> = (
  payload: Payload,
  options: ProcessorOptions<Payload, C>,
) => Promise<ProcessorReturn>

export type BacklogsSorter<Payload> = (
  current: readonly Task<Payload>[],
) => readonly Task<Payload>[]

export type ConveyorInstance<
  Payload,
  ProcessorReturn,
  C extends string = never,
> = Readonly<{
  setCapacity(n: number): void
  setBacklogsLimit(n: number): void
  getState(): ConveyorState

  send(payload: Payload): SentTask<ConveyorSendResult<ProcessorReturn, C>>

  getBacklogs(): Task<Payload>[]
  getProcessing(): Task<Payload>[]
  getTaskStatus(handle: TaskHandle): TaskStatus
  getResultByHandle(
    handle: TaskHandle,
  ): Promise<ConveyorSendResult<ProcessorReturn, C>>

  retireOne(handle: TaskHandle, opts?: { cause?: RetireCauseOf<C> }): RetireResult
  retireOneIgnoreProcessing(
    handle: TaskHandle,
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
  handle: TaskHandle
  payload: Payload
  status: TaskStatus
  retire_signal: RetireSignal<RetireCauseOf<C>>
  retire_cause: Reference<RetireCauseOf<C> | undefined>
  resolve_result: (result: ConveyorSendResult<ProcessorReturn, C>) => void
  getResult(): Promise<ConveyorSendResult<ProcessorReturn, C>>
}>

type ProcessorSettlement<ProcessorReturn, C extends string> = Extract<
  ConveyorSendResult<ProcessorReturn, C>,
  { scene: 'done' | 'processor_failure' }
>

function generateTaskHandle(desc: string = 'N/A'): TaskHandle {
  return Object.freeze({
    toString: () => `ConveyorTask(desc=[[${desc}]])`,
    toJSON: () => {
      throw new ConveyorError('TaskHandle cannot be serialized')
    },
  }) as unknown as TaskHandle
}

function normalizeRetireOptions<C extends string>(
  opts?: RetireThisOptions<C> | RetireCauseOf<C>,
): RetireThisOptions<C> {
  if (opts === undefined) {
    return {}
  } else if (typeof opts === 'string') {
    return { cause: opts }
  } else {
    return opts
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
    handle: task.handle,
    payload: task.payload,
    status: task.status,
  })
}

export function Conveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  genDesc: (payload: Payload) => string,
  processor: Processor<Payload, ProcessorReturn, C>,
): ConveyorInstance<Payload, ProcessorReturn, C>
export function Conveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  processor: Processor<Payload, ProcessorReturn, C>,
): ConveyorInstance<Payload, ProcessorReturn, C>
export function Conveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  genDesc_or_processor: ((payload: Payload) => string) | Processor<Payload, ProcessorReturn, C>,
  maybe_processor?: Processor<Payload, ProcessorReturn, C>,
): ConveyorInstance<Payload, ProcessorReturn, C> {
  const genDesc = maybe_processor === undefined
    ? () => 'N/A'
    : genDesc_or_processor as (payload: Payload) => string
  const processor = maybe_processor ?? (
    genDesc_or_processor as Processor<Payload, ProcessorReturn, C>
  )
  const backlogs_limit = Memory<number>(D_CONVEYOR_BACKLOGS_LIMIT, {
    checker: CheckNonNegativeLimit('backlogs_limit'),
  })

  const backlogs = Memory<TaskHandle[]>([])
  const processing_slots = new Map<TaskHandle, () => void>()
  const task_pool = new WeakMap<
    TaskHandle,
    InternalTask<Payload, ProcessorReturn, C>
  >()

  let is_sorting = false

  function getTask(handle: TaskHandle): InternalTask<Payload, ProcessorReturn, C> {
    const task = task_pool.get(handle)
    if (task === undefined) {
      throw new ConveyorError(`Task not found: ${String(handle)}`)
    } else {
      return task
    }
  }

  function toViews(handles: readonly TaskHandle[]): Task<Payload>[] {
    return handles.map(handle => toView(getTask(handle)))
  }

  // 状态是 InternalTask 中唯一需要变化的部分；通过替换 record 实现不可变更新，
  // backlogs / processing_slots 只保存 TaskHandle，不需要同步替换集合元素。
  function mutateTaskStatus(
    handle: TaskHandle,
    status: TaskStatus,
  ): InternalTask<Payload, ProcessorReturn, C> {
    const task = getTask(handle)
    const next: InternalTask<Payload, ProcessorReturn, C> = {
      ...task,
      status,
    }
    task_pool.set(handle, next)
    return next
  }

  // backlogsSorting 的 sorter 执行期间只允许读操作；所有写方法都经过这里。
  function WithSorting<Args extends unknown[], T>(
    fn: (...args: Args) => T,
  ): (...args: Args) => T {
    return (...args) => {
      if (is_sorting) {
        throw new ConveyorError(
          'Cannot call Conveyor methods inside backlogsSorting',
        )
      }
      return fn(...args)
    }
  }

  function isSwamped(): boolean {
    return backlogs.get().length >= backlogs_limit.get()
  }

  function takeRelease(handle: TaskHandle): (() => void) | undefined {
    const release = processing_slots.get(handle)
    processing_slots.delete(handle)
    return release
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

  function settleProcessorTask(
    task_handle: TaskHandle,
    result: ProcessorSettlement<ProcessorReturn, C>,
  ): void {
    const current = task_pool.get(task_handle)
    if (current !== undefined && current.status === 'processing') {
      const status: TaskStatus = result.scene === 'done' ? 'done' : 'failure'
      const settled_task = mutateTaskStatus(task_handle, status)
      const release = takeRelease(task_handle)

      settled_task.resolve_result(result)
      release?.()
    }
  }

  function execProcessor(task: InternalTask<Payload, ProcessorReturn, C>): void {
    let promise: Promise<ProcessorReturn>

    try {
      promise = Promise.resolve(
        processor(task.payload, {
          handle: task.handle,
          retire_signal: task.retire_signal,
          retireThis: (opts) => retireOneBy(task.handle, normalizeRetireOptions(opts)),
          getResultByHandle: (target_handle) => getTask(target_handle).getResult(),
        }),
      )
    } catch (error) {
      promise = Promise.reject(error)
    }

    promise.then(
      return_value => settleProcessorTask(task.handle, { scene: 'done', return_value }),
      error => settleProcessorTask(task.handle, { scene: 'processor_failure', error }),
    )
  }

  function startTask(task_handle: TaskHandle, release: () => void): void {
    const task = mutateTaskStatus(task_handle, 'processing')
    processing_slots.set(task_handle, release)
    execProcessor(task)
  }

  // Conveyor 的排序、retire waiting 和 backlogs_limit 都要求自己持有待处理队列，
  // 因此把 backlogs 作为 scheduler 的外部队列注入；scheduler 只负责容量和 pump。
  const queue: TaskQueue<TaskHandle> = {
    push(task_handle) {
      backlogs.update([...backlogs.get(), task_handle])
    },
    size: () => backlogs.get().length,
    take() {
      const task_handles = backlogs.get()
      const task_handle = task_handles[0]
      backlogs.update(task_handles.slice(1))
      return task_handle
    },
  }

  const scheduler = TaskScheduler<TaskHandle>(D_CONVEYOR_CAPACITY, startTask, queue)

  function toState(): ConveyorState {
    const is_working = processing_slots.size > 0

    if (scheduler.getCapacity() === 0) {
      return is_working ? 'working/in_paused' : 'paused'
    } else if (is_working) {
      return isSwamped() ? 'working/swamped' : 'working/controlled'
    } else {
      return 'idle'
    }
  }

  function retireWaiting(
    handle: TaskHandle,
    cause: RetireCauseOf<C>,
  ): Exclude<RetireResult, { scene: 'in_processing' }> {
    const task = task_pool.get(handle)
    if ((task === undefined) || (task.status !== 'waiting')) {
      return { scene: 'not_found' }
    } else {
      backlogs.update(backlogs.get().filter(task_handle => task_handle !== handle))
      const retired_task = mutateTaskStatus(handle, 'retired/in_waiting')
      retired_task.resolve_result({ scene: 'retired/in_waiting', cause })
      return { scene: 'retired' }
    }
  }

  function retireProcessing(
    handle: TaskHandle,
    cause: RetireCauseOf<C>,
  ): RetireResult {
    const task = task_pool.get(handle)
    if (task === undefined || task.status !== 'processing') {
      return { scene: 'not_found' }
    } else {
      // 先释放槽位，再触发 retire / resolve，保证中断处理器看到的是已释放状态。
      const release = takeRelease(handle)
      const retired_task = mutateTaskStatus(handle, 'retired/in_processing')
      triggerRetireSignal(retired_task, cause)
      retired_task.resolve_result({ scene: 'retired/in_processing', cause })
      release?.()
      return { scene: 'in_processing' }
    }
  }

  function retireOneBy(
    handle: TaskHandle,
    opts?: RetireThisOptions<C>,
  ): RetireResult {
    const cause = opts?.cause ?? D_CONVEYOR_RETIRE_CAUSE
    const result = retireWaiting(handle, cause)
    if (result.scene !== 'not_found') {
      return result
    } else {
      return retireProcessing(handle, cause)
    }
  }

  function resolveSorted(
    current_handles: readonly TaskHandle[],
    sorted_views: readonly Task<Payload>[],
  ): TaskHandle[] {
    if (sorted_views.length !== current_handles.length) {
      throw new ConveyorError(
        'backlogsSorting must return a permutation of current backlogs',
      )
    } else {
      const by_handle = new Set(current_handles)
      const ordered: TaskHandle[] = []

      for (const view of sorted_views) {
        if (!by_handle.has(view.handle)) {
          throw new ConveyorError(
            'backlogsSorting must return a permutation of current backlogs',
          )
        } else {
          by_handle.delete(view.handle)
          ordered.push(view.handle)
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
    const handle = generateTaskHandle(genDesc(payload))
    const [resolve_result, , promise] = OuterPromise<
      ConveyorSendResult<ProcessorReturn, C>
    >()
    const retire_signal = createRetireSignal<RetireCauseOf<C>>()
    const getResult = () => promise

    const task: InternalTask<Payload, ProcessorReturn, C> = {
      handle,
      payload,
      status: 'waiting',
      retire_signal: retire_signal.signal,
      retire_cause: retire_signal.cause,
      resolve_result,
      getResult,
    }

    task_pool.set(handle, task)

    return {
      task,
      sent: Object.freeze({
        handle,
        getResult,
      }),
    }
  }

  function overflowSentTask(payload: Payload): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
    // overflow 不会创建 record；返回的 handle 只用于标识本次 SentTask。
    const handle = generateTaskHandle(genDesc(payload))
    const promise = Promise.resolve(
      __overflow_result as ConveyorSendResult<ProcessorReturn, C>,
    )

    return Object.freeze({
      handle,
      getResult: () => promise,
    })
  }

  return Object.freeze({
    setCapacity: WithSorting(scheduler.setCapacity),

    setBacklogsLimit: WithSorting(backlogs_limit.update),

    getState: toState,

    send: WithSorting((payload: Payload) => {
      if (isSwamped()) {
        return overflowSentTask(payload)
      } else {
        const { task, sent } = createTask(payload)
        scheduler.enqueue(task.handle)
        return sent
      }
    }),

    getBacklogs: () => toViews(backlogs.get()),

    getProcessing: () => toViews([...processing_slots.keys()]),

    getTaskStatus: handle => getTask(handle).status,

    getResultByHandle: handle => getTask(handle).getResult(),

    retireOneIgnoreProcessing: WithSorting((
      handle: TaskHandle,
      opts?: { cause?: RetireCauseOf<C> },
    ) => retireWaiting(handle, opts?.cause ?? D_CONVEYOR_RETIRE_CAUSE)),

    retireOne: WithSorting((
      handle: TaskHandle,
      opts?: RetireThisOptions<C>,
    ): RetireResult => retireOneBy(handle, opts)),

    // 一次性排序：只改变当前 waiting 队列的顺序，不保存 sorter，也不自动
    // 重排后续 send 的任务。需要保证优先级时先 setCapacity(0) 暂停再排序。
    backlogsSorting: WithSorting((sorter: BacklogsSorter<Payload>) => {
      const current_handles = backlogs.get()
      if (current_handles.length !== 0) {
        const views = toViews(current_handles)
        let sorted_views: readonly Task<Payload>[]

        is_sorting = true
        try {
          sorted_views = sorter(views)
        } finally {
          is_sorting = false
        }

        const ordered_handles = resolveSorted(current_handles, sorted_views)
        // 拷贝后再写入，避免 sorter 保留返回数组并在之后修改它。
        backlogs.update(ordered_handles.slice())
      }
    }),
  })
}
