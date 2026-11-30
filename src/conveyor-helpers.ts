import {
  type ConveyorInstance,
  type ConveyorSendResult,
  type Processor,
  type RetireCauseOf,
  type SentTask,
  type TaskHandle,
} from './conveyor'
import { D_CONVEYOR_RETIRE_CAUSE } from './internal/defaults'
import { Timer } from './timer'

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
    con.retireOne(task.handle, { cause })
  }
  for (const task of con.getProcessing()) {
    con.retireOne(task.handle, { cause })
  }
}

/** 超时退休时约定的 cause；`isTimeoutResult` 以此判断结果是否由超时产生。 */
export const TIMEOUT_RETIRE_CAUSE = 'timeout' as const

function assertTime(time: number) {
  if (!Number.isSafeInteger(time)) {
    throw new TypeError('time should be a safe integer')
  } else if (time < 0) {
    throw new RangeError('time should >= 0')
  }
}

export type ProcessorTimerOptions<
  Payload,
  ProcessorReturn,
  C extends string = never,
> = Readonly<{
  /** 从 processor 开始执行算起的超时时间；`Infinity` 表示不超时。 */
  time: number
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
  /** 超时回调，通常在这里调用 `con.retireOne(handle, { cause: 'timeout' })`。 */
  onTimeout?: (handle: TaskHandle) => void
  /** 实际的业务 processor。 */
  processor: Processor<Payload, ProcessorReturn, C>
}>

/**
 * 给 processor 加上「执行超时」：processor 开始执行时启动计时，超时后调用
 * `onTimeout(handle)`；processor 结束、抛错或任务被 retire 时自动取消计时。
 *
 * ```ts
 * const con = Conveyor<number, void, 'timeout'>(ProcessorTimer({
 *   time: 3000,
 *   onTimeout(handle) {
 *     con.retireOne(handle, { cause: 'timeout' })
 *   },
 *   async processor(payload, { retire_signal }) { ... },
 * }))
 * ```
 *
 * 计时只覆盖 processing 阶段；需要从 `send` 开始计时（含 waiting 阶段）时使用
 * {@link SendTimer}。
 */
export function ProcessorTimer<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  options: ProcessorTimerOptions<Payload, ProcessorReturn, C>,
): Processor<Payload, ProcessorReturn, C> {
  const { time, processor, onTimeout } = options
  const clock = options.clock ?? Date.now

  if (time !== Infinity) {
    assertTime(time)
  }

  return async function timedProcessor(payload, { handle, retire_signal }) {
    if (time === Infinity) {
      return processor(payload, { handle, retire_signal })
    }

    const timer = Timer(clock, () => {
      onTimeout?.(handle)
    })
    timer.set(time)

    const cancel = () => timer.cancel()
    // 任务已被 retire（例如 waiting 阶段超时或主动退休）时，不再重复触发 onTimeout。
    const cancelReceive = retire_signal.receive(cancel)

    try {
      return await processor(payload, { handle, retire_signal })
    } finally {
      cancelReceive()
      cancel()
    }
  }
}

export type SendTimerOptions<C extends string> = Readonly<{
  /** 从 `send` 开始算起的超时时间；`Infinity` 表示不超时。 */
  time: number
  /** 超时 retire 时使用的 cause；通常传 `'timeout'`，需要 Conveyor 的 cause 泛型包含它。 */
  cause: RetireCauseOf<C>
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
}>

/**
 * `send` + 超时的组合：发送任务并立即开始计时，超时后对任务调用
 * `retireOne(handle, { cause })`；任务结算后自动取消计时。
 *
 * 返回值与 `con.send` 相同，可以直接 `await sent.getResult()`。
 *
 * ```ts
 * const task = SendTimer(con, payload, { time: 1000, cause: 'timeout' })
 * const result = await task.getResult()
 * ```
 */
export function SendTimer<
  Payload,
  ProcessorReturn,
  C extends string,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  payload: Payload,
  options: SendTimerOptions<C>,
): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
  const { time, cause } = options
  const clock = options.clock ?? Date.now

  if (time !== Infinity) {
    // 先校验再 send，避免参数非法时留下一个已入队的任务。
    assertTime(time)
  }

  const sent = con.send(payload)

  if (time !== Infinity) {
    const timer = Timer(clock, () => {
      con.retireOne(sent.handle, { cause })
    })
    timer.set(time)

    const cancel = () => timer.cancel()
    sent.getResult().then(cancel, cancel)
  }

  return sent
}

/**
 * 判断一次结算结果是否由超时产生：场景为 `retired/in_waiting` 或
 * `retired/in_processing`，且 `cause` 为 {@link TIMEOUT_RETIRE_CAUSE}。
 */
export function isTimeoutResult<ProcessorReturn, C extends string>(
  result: ConveyorSendResult<ProcessorReturn, C>,
): boolean {
  if (result.scene === 'retired/in_waiting' || result.scene === 'retired/in_processing') {
    return String(result.cause) === TIMEOUT_RETIRE_CAUSE
  } else {
    return false
  }
}
