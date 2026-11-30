import {
  type ConveyorInstance,
  type ConveyorSendResult,
  type Processor,
  type RetireCauseOf,
  type RetireThis,
  type SentTask,
  type TaskHandle,
} from './conveyor'
import { D_CONVEYOR_RETIRE_CAUSE } from './internal/defaults'
import { type Memory } from './memory'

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

/**
 * 超时时间：固定毫秒数，或一个可被实时修改的 `Memory<number>`。
 * 传 `Memory` 时，运行中的计时会跟随更新，新值按「从开始算起的总时长」重新计算。
 */
export type TimeValue = number | Memory<number>

/** 超时回调收到的上下文。 */
export type TimeoutContext<Payload, C extends string> = Readonly<{
  /** 退休当前任务；等价于对当前任务调用 `retireOne`。 */
  retireThis: RetireThis<C>
  /** 当前任务提交时的 payload。 */
  payload: Payload
  /** 从开始计时到超时触发经过的毫秒数。 */
  elapsed_time: number
}>

function readTime(time: TimeValue): number {
  return typeof time === 'number' ? time : time.get()
}

function assertTime(time: number) {
  if (!Number.isSafeInteger(time)) {
    throw new TypeError('time should be a safe integer')
  } else if (time < 0) {
    throw new RangeError('time should >= 0')
  }
}

type RunningTimeout = Readonly<{
  cancel(): void
  elapsedTime(): number
}>

/**
 * 从调用时刻开始计时，到点调用 onFire；跟随 `Memory` 更新重新计算剩余时间。
 * `Infinity` 表示暂停计时（之后仍可改回有限值重新计时）。
 */
function startTimeout(
  time: TimeValue,
  clock: () => number,
  onFire: (elapsed_time: number) => void,
): RunningTimeout {
  const start_time = clock()
  let timeout_id: ReturnType<typeof setTimeout> | undefined
  let is_fired = false
  let is_stopped = false

  const elapsedTime = () => clock() - start_time

  function clearScheduled() {
    if (timeout_id !== undefined) {
      clearTimeout(timeout_id)
      timeout_id = undefined
    }
  }

  function fire() {
    if (is_fired || is_stopped) { return }
    is_fired = true
    clearScheduled()
    onFire(elapsedTime())
  }

  function schedule(total: number) {
    clearScheduled()

    if (total === Infinity) { return }

    assertTime(total)

    const remaining_time = total - elapsedTime()
    if (remaining_time <= 0) {
      fire()
    } else {
      timeout_id = setTimeout(fire, remaining_time)
    }
  }

  const stopWatch = typeof time === 'number'
    ? () => {}
    : time.watch(new_time => {
      if (!is_fired && !is_stopped) {
        schedule(new_time)
      }
    })

  schedule(readTime(time))

  return {
    cancel() {
      is_stopped = true
      clearScheduled()
      stopWatch()
    },
    elapsedTime,
  }
}

export type ProcessorTimerOptions<
  Payload,
  ProcessorReturn,
> = Readonly<{
  /** 从 processor 开始执行算起的超时时间；`Infinity` 表示不超时。 */
  time: TimeValue
  /** 默认 `onTimeout` 使用的 cause，默认 `'default'`。 */
  retire_cause?: string
  /** 超时回调；默认对当前任务执行 `retireThis({ cause: retire_cause })`。 */
  onTimeout?: (context: TimeoutContext<Payload, string>) => void
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
  /** 实际的业务 processor。 */
  processor: Processor<Payload, ProcessorReturn, string>
}>

/**
 * 给 processor 加上「执行超时」：processor 开始执行时启动计时，超时后调用
 * `onTimeout(context)`；processor 结束、抛错或任务被 retire 时自动取消计时。
 *
 * 返回的是「不限定 cause 类型」的 processor，可以交给任意 cause 泛型的
 * `Conveyor`；cause 的校验在 `Conveyor` 侧完成。
 *
 * ```ts
 * const con = Conveyor<number, void, 'timeout'>(ProcessorTimer({
 *   time: Memory(3000),
 *   retire_cause: 'timeout',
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
>(
  options: ProcessorTimerOptions<Payload, ProcessorReturn>,
): Processor<Payload, ProcessorReturn, any> {
  const { time, processor } = options
  const retire_cause = options.retire_cause ?? D_CONVEYOR_RETIRE_CAUSE
  const clock = options.clock ?? Date.now
  const onTimeout = options.onTimeout ?? (({ retireThis }) => {
    retireThis({ cause: retire_cause })
  })

  const initial_time = readTime(time)
  if (initial_time !== Infinity) {
    assertTime(initial_time)
  }

  const timedProcessor: Processor<Payload, ProcessorReturn, any> =
    async (payload, { handle, retire_signal, retireThis }) => {
      const timeout = startTimeout(time, clock, elapsed_time => {
        onTimeout({ retireThis, payload, elapsed_time })
      })

      // 任务被提前 retire（例如 waiting 阶段超时或主动退休）时，不再触发 onTimeout。
      const cancelReceive = retire_signal.receive(() => { timeout.cancel() })

      try {
        return await processor(payload, { handle, retire_signal, retireThis })
      } finally {
        cancelReceive()
        timeout.cancel()
      }
    }

  return timedProcessor
}

export type SendTimerOptions<Payload, C extends string> = Readonly<{
  /** 从 `send` 开始算起的超时时间；`Infinity` 表示不超时。 */
  time: TimeValue
  /** 默认 `onTimeout` 使用的 cause，默认 `'default'`。 */
  retire_cause?: RetireCauseOf<C>
  /** 超时回调；默认对当前任务执行 `retireThis({ cause: retire_cause })`。 */
  onTimeout?: (context: TimeoutContext<Payload, C>) => void
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
}>

/**
 * `send` + 超时的组合：发送任务并立即开始计时，超时后调用 `onTimeout(context)`；
 * 任务结算后自动取消计时。
 *
 * 返回值与 `con.send` 相同，可以直接 `await sent.getResult()`。
 *
 * ```ts
 * const task = SendTimer(con, payload, {
 *   time: Memory(1000),
 *   retire_cause: 'timeout',
 * })
 * ```
 */
export function SendTimer<
  Payload,
  ProcessorReturn,
  C extends string,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  payload: Payload,
  options: SendTimerOptions<Payload, C>,
): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
  const { time } = options
  const retire_cause = options.retire_cause ?? D_CONVEYOR_RETIRE_CAUSE
  const clock = options.clock ?? Date.now
  const onTimeout = options.onTimeout ?? (({ retireThis }) => {
    retireThis({ cause: retire_cause })
  })

  // 先校验再 send，避免参数非法时留下一个已入队的任务。
  const initial_time = readTime(time)
  if (initial_time !== Infinity) {
    assertTime(initial_time)
  }

  const sent = con.send(payload)

  const retireThis: RetireThis<C> = (opts) => {
    const cause = typeof opts === 'string' ? opts : (opts?.cause ?? retire_cause)
    return con.retireOne(sent.handle, { cause })
  }

  const timeout = startTimeout(time, clock, elapsed_time => {
    onTimeout({ retireThis, payload, elapsed_time })
  })

  const cancel = () => { timeout.cancel() }
  sent.getResult().then(cancel, cancel)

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
