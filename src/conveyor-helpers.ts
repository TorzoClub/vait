import {
  type ConveyorInstance,
  type ConveyorSendResult,
  type RetireCauseOf,
  type SentTask,
} from './conveyor'
import { D_CONVEYOR_RETIRE_CAUSE } from './internal/defaults'
import { Reference } from './ref'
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

/** 超时到点后，任务会被 retire 成 `retired/*` 并携带 `cause: 'timeout'`。 */
export const TIMEOUT_RETIRE_CAUSE = 'timeout' as const

export type TimeoutRetire = Readonly<{
  /** 取消超时；任务已经结算或已经超时时调用无副作用。 */
  cancel(): void
  /** 超时是否已经触发（即是否调用过 `retireOne`）；任务先结算时为 `false`。 */
  isTimedOut(): boolean
}>

export type RetireAfterTimeoutOptions = Readonly<{
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
}>

/**
 * 给已发出的任务挂一个超时：`ms` 毫秒后对它调用
 * `retireOne(handle, { cause: 'timeout' })`。
 *
 * - 任务在超时前结算时自动取消 Timer；
 * - `ms` 为 `Infinity` 表示不设置超时；
 * - `ms` 不是安全整数或为负数时同步抛错（与 `Timer.set` 一致）。
 *
 * 超时可能落在 waiting 或 processing 阶段，结果场景分别是
 * `retired/in_waiting` / `retired/in_processing`，可用 {@link isTimeoutResult} 判断。
 */
export function retireAfterTimeout<
  Payload,
  ProcessorReturn,
  Extra extends string = never,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, typeof TIMEOUT_RETIRE_CAUSE | Extra>,
  sent: SentTask<ConveyorSendResult<ProcessorReturn, typeof TIMEOUT_RETIRE_CAUSE | Extra>>,
  ms: number,
  options: RetireAfterTimeoutOptions = {},
): TimeoutRetire {
  const clock = options.clock ?? Date.now
  const [isTimedOut, setTimedOut] = Reference.tuple(false)

  const timer = Timer(clock, () => {
    setTimedOut(true)
    con.retireOne(sent.handle, { cause: TIMEOUT_RETIRE_CAUSE })
  })

  // 先设置超时：非法 ms 直接同步抛出，不留下结果监听。
  if (ms !== Infinity) {
    timer.set(ms)
  }

  const cancel = () => { timer.cancel() }
  // getResult 只会 resolve；无论成功、失败、overflow 还是被 retire，都停止计时。
  sent.getResult().then(cancel, cancel)

  return Object.freeze({
    cancel,
    isTimedOut,
  })
}

/**
 * `send` + {@link retireAfterTimeout} 的组合：发送任务并立即挂上超时。
 * 新代码需要超时控制时优先用它，而不是手动组合 `Timer` 与 `retireOne`。
 */
export function sendWithTimeout<
  Payload,
  ProcessorReturn,
  Extra extends string = never,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, typeof TIMEOUT_RETIRE_CAUSE | Extra>,
  payload: Payload,
  ms: number,
  options: RetireAfterTimeoutOptions = {},
): Readonly<{
  sent: SentTask<ConveyorSendResult<ProcessorReturn, typeof TIMEOUT_RETIRE_CAUSE | Extra>>
  timeout: TimeoutRetire
}> {
  const sent = con.send(payload)
  const timeout = retireAfterTimeout(con, sent, ms, options)

  return Object.freeze({ sent, timeout })
}

/**
 * 判断一次结算结果是否由超时产生：场景为 `retired/in_waiting` 或
 * `retired/in_processing`，且 `cause` 为 `'timeout'`。
 *
 * 只有通过超时 helper（或显式 `retireOne(handle, { cause: 'timeout' })`）退休的任务才会命中。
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
