import { Reference } from "./ref"
import { OuterPromise } from "./outer-promise"
import { Signal } from "./signal"
import { ConveyorTimer } from "./internal/conveyor-timer"
import { getWeakMapItem, type Brand, removeItem, weakMapItemIfExist } from "./internal/utils"

type TaskID = Brand<Symbol, 'TaskID'>

export type AbortCause = 'destroy' | 'outside' | 'timeout'

export type ConveyorState =
  | 'idle'                // 空闲
  | 'paused'              // 暂停，即 Valve.get() === 0
  | 'working/controlled'  // 即 isWorking() === true 的情况
  | 'working/swamped'     // 即 isWorking() === true && isSwamped() === true 的情况
  | 'working/in_paused'   // 即 isWorking() === true && Valve.get() === 0
  | 'destroyed'           // 即 isDestroy() === true 的情况

export type RetireResult =
  | { scene: 'not_found' }
  | { scene: 'retired' }
  | { scene: 'in_processing' }

export type TaskStatus =
  | 'waiting'
  | 'processing'
  | 'failure'
  | 'done'
  | 'retired/in_processing'
  | 'retired/in_waiting'
  | 'timeout/in_waiting'
  | 'timeout/in_processing'
  | 'destroyed/in_waiting'
  | 'destroyed/in_processing'

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'done',
  'failure',
  'retired/in_processing',
  'retired/in_waiting',
  'timeout/in_waiting',
  'timeout/in_processing',
  'destroyed/in_waiting',
  'destroyed/in_processing',
])

export type ConveyorSendResult<ProcessorReturn> =
  | Readonly<{ scene: 'done', return_value: ProcessorReturn }>
  | Readonly<{ scene: 'overflow' }>
  | Readonly<{ scene: 'processor_failure', error: unknown }>
  | Readonly<{ scene: 'retired/in_waiting' }>
  | Readonly<{ scene: 'retired/in_processing' }>
  | Readonly<{ scene: 'timeout/in_waiting', elapsed_time: number }>
  | Readonly<{ scene: 'timeout/in_processing', elapsed_time: number }>
  | Readonly<{ scene: 'destroyed/in_waiting' }>
  | Readonly<{ scene: 'destroyed/in_processing' }>

const __overflow_result: Readonly<{ scene: 'overflow' }> = Object.freeze({ scene: 'overflow' })

type ConveyorErrorSource = 'Processor' | 'Internal'

export class ConveyorError extends Error {
  source: ConveyorErrorSource
  constructor(source: ConveyorErrorSource, msg: string, opts: { cause?: unknown }) {
    super(msg, opts)
    this.source = source
  }
}

function isTerminalStatus(status: TaskStatus | undefined) {
  return status !== undefined && TERMINAL_STATUSES.has(status)
}

// Processor 函数签名
type Processor<Payload, ProcessorReturn> = (
  payload: Payload,
  o: {
    id: TaskID,
    abort_signal: Signal<AbortCause>,
  }
) => Promise<ProcessorReturn>

const sym_hook_willProcess = Symbol('sym_hook_willProcess')

type Task<Payload> = Readonly<{
  id: TaskID
  payload: Payload

  [sym_hook_willProcess]: () => void
}>

type ConveyorSignals<Payload> = Readonly<{
  sig_processor_failure: Signal<{ task: Task<Payload>, error: unknown }>
  sig_processor_will_process: Signal<Task<Payload>>
  sig_processor_processed: Signal<Task<Payload>>
  sig_processor_done: Signal<Task<Payload>>
}>

export type ConveyorInstance<Payload, ProcessorReturn> = Readonly<{
  setValve(n: number): void
  setBacklogsLimit(n: number): void
  setWaitingTimeout(n: number): void
  setProcessingTimeout(n: number): void

  getState(): ConveyorState

  send(payload: Payload): Promise<ConveyorSendResult<ProcessorReturn>>

  getBacklogs(): Task<Payload>[]
  getProcessing(): Task<Payload>[]

  getTaskStatus(id: TaskID): TaskStatus
  retireOneIgnoreProcessing(id: Task<Payload>['id']): Exclude<RetireResult, { scene: 'in_processing' }>
  retireOne(id: Task<Payload>['id']): RetireResult

  destroy(): void

  signals: ConveyorSignals<Payload>
}>

function allocTaskID(): TaskID {
  return Symbol('Conveyor Task ID') as unknown as TaskID
}

function Guard(
  failWhen: () => boolean
) {
  return (guardFn: () => never) =>
    <A extends unknown[], T>(fn: (...args: A) => T) =>
      (...args: A) => (
        failWhen() ? guardFn() : fn(...args)
      )
}

const conveyor_defaults = Object.freeze({
  valve: 1,
  backlogs_limit: Infinity,
  waiting_time: -1,
  processing_time: -1,
})

function assertBacklogsLimit(v: number) {
  if (v !== Infinity && !Number.isInteger(v)) {
    throw new TypeError('backlogs_limit should be integer or Infinity')
  }
  if (v < 0) {
    throw new RangeError('backlogs_limit should >= 0')
  }
}

const __promise_pool = new WeakMap<Promise<any>, TaskID>()
function getTaskIDByPromise(p: Promise<any>) {
  return __promise_pool.get(p)
}
function setTaskIDByPromise(promise: Promise<any>, task_id: TaskID) {
  __promise_pool.set(promise, task_id)
}
Conveyor.getTaskIDByPromise = getTaskIDByPromise

export function Conveyor<Payload, ProcessorReturn>(
  processor: Processor<Payload, ProcessorReturn>
): ConveyorInstance<Payload, ProcessorReturn> {
  const sig_destroyed = Signal()
  const [isDestroy, setDestroy] = Reference.tuple(false) as unknown as [ () => boolean, (b: true) => void ]
  const WithDestroy = Guard(isDestroy)(() => {
    throw new ConveyorError('Internal', 'This Conveyor is destroyed', {})
  })

  const signals: ConveyorSignals<Payload> = Object.freeze({
    sig_processor_failure: Signal<{ task: Task<Payload>, error: unknown }>(),
    sig_processor_will_process: Signal<Task<Payload>>(),
    sig_processor_processed: Signal<Task<Payload>>(),
    sig_processor_done: Signal<Task<Payload>>(),
  })

  const waitingTimer = ConveyorTimer<TaskID>()
  const processingTimer = ConveyorTimer<TaskID>()

  const [getValve, __setValve] = Reference.tuple<number>(conveyor_defaults.valve)
  const [getBacklogsLimit, setBacklogsLimitState] = Reference.tuple(conveyor_defaults.backlogs_limit)
  const [getBacklogs, setBacklogs] = Reference.tuple<Task<Payload>[]>([])

  const task_done_pool = new WeakMap<TaskID, Signal<ConveyorSendResult<ProcessorReturn>>>()
  function triggerDoneSignal(task_id: TaskID, result: ConveyorSendResult<ProcessorReturn>) {
    weakMapItemIfExist(task_done_pool, task_id, done_signal => {
      done_signal.trigger(result)
    })
  }

  const task_status_pool = new WeakMap<TaskID, TaskStatus>()
  function taskIsProcessing(task_id: TaskID) {
    return 'processing' === task_status_pool.get(task_id)
  }
  function taskIsTerminalStatus(task_id: TaskID) {
    return isTerminalStatus(task_status_pool.get(task_id))
  }
  function setTaskStatus(task_id: TaskID, status: TaskStatus): void {
    const current_status = task_status_pool.get(task_id)
    if (!isTerminalStatus(current_status)) {
      task_status_pool.set(task_id, status)
    }
  }

  const task_abort_pool = new WeakMap<TaskID, Signal<AbortCause>>()
  function getAbortSignal(task_id: TaskID) {
    return getWeakMapItem(task_abort_pool, task_id, () => Signal<AbortCause>())
  }

  const processing_slots = new Set<Task<Payload>>()

  function getProcessing(): Task<Payload>[] {
    return [...processing_slots]
  }

  function removeProcessingTask(task_id: TaskID) {
    for (const task of processing_slots) {
      if (task.id === task_id) {
        processing_slots.delete(task)
        return
      }
    }
  }

  let is_starting = false
  let need_start = false

  function startProcessing() {
    // 信号监听器内可能同步调用 retireOne / setValve / send 等 API，
    // 从而重入 startProcessing。这里把重入折叠回当前循环，避免在
    // sig_processor_will_process 的监听器内再次触发同一个 Signal。
    if (is_starting) {
      need_start = true
      return
    }

    is_starting = true
    try {
      do {
        need_start = false

        while (!isDestroy()) {
          const concurrency = getValve()

          if (!(processing_slots.size < concurrency)) { break }

          const tasks = getBacklogs()
          if (tasks.length === 0) { break }

          // 一次只取一个任务；启动后继续循环补位，每轮重新检查 destroy。
          const task = tasks[0]
          setBacklogs(tasks.slice(1))
          processing_slots.add(task)

          const abort_signal = getAbortSignal(task.id)

          waitingTimer.stop(task.id)
          setTaskStatus(task.id, 'processing')

          const cancelDestroyedWatcher = Signal.once(sig_destroyed, () => {
            if (!taskIsTerminalStatus(task.id)) {
              abort_signal.trigger('destroy')
              waitingTimer.stop(task.id)
              processingTimer.stop(task.id)
              setTaskStatus(task.id, 'destroyed/in_processing')
              triggerDoneSignal(task.id, { scene: 'destroyed/in_processing' })
            }
          })

          const [isProcessingTimeout, setProcessingTimeout] = Reference.tuple(false)

          processingTimer.mount(task.id, (elapsed_time) => {
            if (!taskIsTerminalStatus(task.id)) {
              setProcessingTimeout(true)

              cancelDestroyedWatcher()

              abort_signal.trigger('timeout')

              processing_slots.delete(task)
              setTaskStatus(task.id, 'timeout/in_processing')

              triggerDoneSignal(task.id, { scene: 'timeout/in_processing', elapsed_time })

              startProcessing()
            }
          })

          const execProcessor = () => {
            let promiseMiddle: Promise<ProcessorReturn>
            try {
              promiseMiddle = Promise.resolve(
                processor(task.payload, { id: task.id, abort_signal })
              )
            } catch (error) {
              promiseMiddle = Promise.reject(error)
            }

            promiseMiddle.then(return_value => {
              if (taskIsProcessing(task.id)) {
                setTaskStatus(task.id, 'done')
                triggerDoneSignal(task.id, {
                  scene: 'done',
                  return_value
                })
                signals.sig_processor_done.trigger(task)
              }
            }).catch(error => {
              if (taskIsProcessing(task.id)) {
                setTaskStatus(task.id, 'failure')
                triggerDoneSignal(task.id, {
                  scene: 'processor_failure',
                  error
                })
                signals.sig_processor_failure.trigger({ task, error })
              }
            }).finally(() => {
              if (!isProcessingTimeout()) {
                processingTimer.stop(task.id)
                cancelDestroyedWatcher()
                processing_slots.delete(task)
                signals.sig_processor_processed.trigger(task)
                startProcessing()
              }
            })
          }

          task[sym_hook_willProcess]()

          signals.sig_processor_will_process.trigger(task)

          // 这里再判断 isDestroy() / taskIsProcessing()，是因为上面刚触发了
          // sig_processor_will_process，它的 handler 可能同步调用 destroy() 或
          // retireOne()：
          // - destroy() 之后不能再启动 processor；
          // - retireOne() 之后任务已不在 processing，也不能再启动 processor。
          if (isDestroy()) {
            cancelDestroyedWatcher()
            waitingTimer.stop(task.id)
            processingTimer.stop(task.id)
            processing_slots.delete(task)
          } else if (!taskIsProcessing(task.id)) {
            cancelDestroyedWatcher()
            processing_slots.delete(task)
          } else {
            execProcessor()
          }
        }
      } while (need_start && !isDestroy())
    } finally {
      is_starting = false
    }
  }

  function getDoneSignal(task_id: TaskID) {
    return getWeakMapItem(task_done_pool, task_id, () => Signal<ConveyorSendResult<ProcessorReturn>>())
  }

  function isWorking() {
    return processing_slots.size > 0
  }

  function isSwamped() {
    return getBacklogs().length >= getBacklogsLimit()
  }

  function getState(): ConveyorState {
    if (isDestroy()) {
      return 'destroyed'
    } else {
      const is_working = isWorking()
      if (getValve() === 0) {
        return is_working ? 'working/in_paused' : 'paused'
      } else if (is_working) {
        return isSwamped() ? 'working/swamped' : 'working/controlled'
      } else {
        return 'idle'
      }
    }
  }

  const __internalSend = WithDestroy((payload: Payload) => {
    if (isSwamped()) {
      return Promise.resolve(__overflow_result)
    } else {
      let $_cancelDestroyedWatcherInSend: () => void = () => {}

      const task = Object.freeze({
        id: allocTaskID(),
        payload,
        [sym_hook_willProcess]() {
          $_cancelDestroyedWatcherInSend()
        }
      })

      const done_signal = getDoneSignal(task.id)

      const [resolve, , promise] = OuterPromise<ConveyorSendResult<ProcessorReturn>>()

      setBacklogs([...getBacklogs(), task])

      const cancelDoneWatcher = Signal.once(done_signal, (r) => {
        waitingTimer.stop(task.id)
        $_cancelDestroyedWatcherInSend()
        resolve(r)
      })
      $_cancelDestroyedWatcherInSend = Signal.once(sig_destroyed, () => {
        cancelDoneWatcher()
        waitingTimer.stop(task.id)
        setTaskStatus(task.id, 'destroyed/in_waiting')
        resolve({ scene: 'destroyed/in_waiting' })
      })

      setTaskStatus(task.id, 'waiting')

      setTaskIDByPromise(promise, task.id)

      waitingTimer.mount(task.id, (elapsed_time) => {
        if (!taskIsTerminalStatus(task.id)) {
          const rm_result = removeBacklogTask(task.id)
          if (rm_result === 'removed') {
            cancelDoneWatcher()
            $_cancelDestroyedWatcherInSend()
            setTaskStatus(task.id, 'timeout/in_waiting')
            resolve({ scene: 'timeout/in_waiting', elapsed_time })
          }
        }
      })

      startProcessing()

      return promise
    }
  })

  function removeBacklogTask(will_remove_task_id: TaskID): 'not_found' | 'removed' {
    const [removed_idx, removed_backlogs] = removeItem(
      getBacklogs(),
      task => will_remove_task_id === task.id
    )
    if (removed_idx === -1) {
      return 'not_found'
    } else {
      setBacklogs(removed_backlogs)
      return 'removed'
    }
  }

  function retireOneWithoutProcessing(will_remove_task_id: TaskID): Exclude<RetireResult, { scene: 'in_processing' }> {
    const rm_result = removeBacklogTask(will_remove_task_id)
    if (rm_result === 'not_found') {
      return { scene: 'not_found' }
    } else {
      waitingTimer.stop(will_remove_task_id)
      setTaskStatus(will_remove_task_id, 'retired/in_waiting')
      triggerDoneSignal(will_remove_task_id, { scene: 'retired/in_waiting' })
      return { scene: 'retired' }
    }
  }

  function destroyConveyor() {
    if (!isDestroy()) {
      for (const task of getBacklogs()) {
        waitingTimer.stop(task.id)
        setTaskStatus(task.id, 'destroyed/in_waiting')
      }

      waitingTimer.clear()
      processingTimer.clear()
      processing_slots.clear()

      setBacklogs([])
      setDestroy(true)
      sig_destroyed.trigger()
    }
  }

  return Object.freeze({
    signals,

    setValve: WithDestroy(v => {
      if (v !== Infinity && !Number.isInteger(v)) {
        throw new TypeError('concurrent_limit should be integer or Infinity')
      } else if (v < 0) {
        throw new RangeError('concurrent_limit should >= 0')
      } else {
        __setValve(v)
        startProcessing()
      }
    }),
    setBacklogsLimit: WithDestroy(n => {
      assertBacklogsLimit(n)
      setBacklogsLimitState(n)
    }),
    setWaitingTimeout: WithDestroy(waitingTimer.setTimeout),
    setProcessingTimeout: WithDestroy(processingTimer.setTimeout),
    getBacklogs: WithDestroy(getBacklogs),
    getProcessing: WithDestroy(getProcessing),
    getState,

    // getTaskStatus 不能被 WithDestroy 包装
    // 因为预期会有 destroyed/* 的 TaskStatus
    getTaskStatus(task_id) {
      const task_status = task_status_pool.get(task_id)
      if (task_status === undefined) {
        throw new ConveyorError('Internal', `Task(task_id=${String(task_id)}) not found`, {
          cause: { task_id }
        })
      } else {
        return task_status
      }
    },
    retireOneIgnoreProcessing: WithDestroy(retireOneWithoutProcessing),
    retireOne: WithDestroy(will_remove_task_id => {
      const result = retireOneWithoutProcessing(will_remove_task_id)
      if ((result.scene === 'not_found') && taskIsProcessing(will_remove_task_id)) {
        waitingTimer.stop(will_remove_task_id)
        processingTimer.stop(will_remove_task_id)
        setTaskStatus(will_remove_task_id, 'retired/in_processing')
        // retire 的语义是立即放弃该任务的并发工位：
        // processor 仍可在后台运行，但不能继续占用阀门槽位。
        // 先移除槽位，再触发 outside 中断，保证中断处理器里看到的就是已释放状态。
        removeProcessingTask(will_remove_task_id)
        getAbortSignal(will_remove_task_id).trigger('outside')
        triggerDoneSignal(will_remove_task_id, { scene: 'retired/in_processing' })
        startProcessing()
        return { scene: 'in_processing' }
      } else {
        return result
      }
    }),
    destroy: destroyConveyor,
    send(payload) {
      try {
        return __internalSend(payload)
      } catch (err) {
        return Promise.reject(err)
      }
    }
  })
}
