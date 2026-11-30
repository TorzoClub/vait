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

const TASK_ID_BRAND: unique symbol = Symbol('vait.TaskID')

export type TaskID = Readonly<{
  toString(): string
  toJSON(): never
  readonly [TASK_ID_BRAND]: true
}>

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
  setCapacity(n: number): void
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

type ProcessorSettlement<ProcessorReturn, C extends string> = Extract<
  ConveyorSendResult<ProcessorReturn, C>,
  { scene: 'done' | 'processor_failure' }
>

function allocTaskID(desc: string = 'N/A'): TaskID {
  return Object.freeze({
    toString: () => `Task(desc=[[${desc}]])`,
    toJSON: () => {
      throw new ConveyorError('TaskID cannot be serialized')
    },
  }) as unknown as TaskID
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

  const backlogs = Memory<TaskID[]>([])
  const processing_slots = new Map<TaskID, () => void>()
  const task_pool = new WeakMap<
    TaskID,
    InternalTask<Payload, ProcessorReturn, C>
  >()

  let is_sorting = false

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

  function takeRelease(id: TaskID): (() => void) | undefined {
    const release = processing_slots.get(id)
    processing_slots.delete(id)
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
    task_id: TaskID,
    result: ProcessorSettlement<ProcessorReturn, C>,
  ): void {
    const current = task_pool.get(task_id)
    if (current !== undefined && current.status === 'processing') {
      const status: TaskStatus = result.scene === 'done' ? 'done' : 'failure'
      const settled_task = mutateTaskStatus(task_id, status)
      const release = takeRelease(task_id)

      settled_task.resolve_result(result)
      release?.()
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
      return_value => settleProcessorTask(task.id, { scene: 'done', return_value }),
      error => settleProcessorTask(task.id, { scene: 'processor_failure', error }),
    )
  }

  function startTask(task_id: TaskID, release: () => void): void {
    const task = mutateTaskStatus(task_id, 'processing')
    processing_slots.set(task_id, release)
    execProcessor(task)
  }

  // Conveyor 的排序、retire waiting 和 backlogs_limit 都要求自己持有待处理队列，
  // 因此把 backlogs 作为 scheduler 的外部队列注入；scheduler 只负责容量和 pump。
  const queue: TaskQueue<TaskID> = {
    push(task_id) {
      backlogs.update([...backlogs.get(), task_id])
    },
    size: () => backlogs.get().length,
    take() {
      const task_ids = backlogs.get()
      const task_id = task_ids[0]
      backlogs.update(task_ids.slice(1))
      return task_id
    },
  }

  const scheduler = TaskScheduler<TaskID>(D_CONVEYOR_CAPACITY, startTask, queue)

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
      const release = takeRelease(id)
      const retired_task = mutateTaskStatus(id, 'retired/in_processing')
      triggerRetireSignal(retired_task, cause)
      retired_task.resolve_result({ scene: 'retired/in_processing', cause })
      release?.()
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
    const id = allocTaskID(genDesc(payload))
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

  function overflowSentTask(payload: Payload): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
    // overflow 不会创建 record；返回的 id 只用于标识本次 SentTask。
    const id = allocTaskID(genDesc(payload))
    const promise = Promise.resolve(
      __overflow_result as ConveyorSendResult<ProcessorReturn, C>,
    )

    return Object.freeze({
      id,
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
        scheduler.enqueue(task.id)
        return sent
      }
    }),

    getBacklogs: () => toViews(backlogs.get()),

    getProcessing: () => toViews([...processing_slots.keys()]),

    getTaskStatus(id) {
      return getTask(id).status
    },

    retireOneIgnoreProcessing: WithSorting((
      id: TaskID,
      opts?: { cause?: RetireCauseOf<C> },
    ) => retireWaiting(id, opts?.cause ?? D_CONVEYOR_RETIRE_CAUSE)),

    retireOne: WithSorting((
      id: TaskID,
      opts?: { cause?: RetireCauseOf<C> },
    ): RetireResult => {
      const cause = opts?.cause ?? D_CONVEYOR_RETIRE_CAUSE
      const result = retireWaiting(id, cause)
      if (result.scene !== 'not_found') {
        return result
      } else {
        return retireProcessing(id, cause)
      }
    }),

    // 一次性排序：只改变当前 waiting 队列的顺序，不保存 sorter，也不自动
    // 重排后续 send 的任务。需要保证优先级时先 setCapacity(0) 暂停再排序。
    backlogsSorting: WithSorting((sorter: BacklogsSorter<Payload>) => {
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
    }),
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
  cause: RetireCauseOf<C> = D_CONVEYOR_RETIRE_CAUSE,
): void {
  con.setCapacity(0)

  for (const task of con.getBacklogs()) {
    con.retireOne(task.id, { cause })
  }
  for (const task of con.getProcessing()) {
    con.retireOne(task.id, { cause })
  }
}
