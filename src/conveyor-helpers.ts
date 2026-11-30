import {
  Conveyor,
  type ConveyorInstance,
  type ConveyorSendResult,
  type Processor,
  type RetireCauseOf,
  type RetireResult,
  type SentTask,
  type TaskHandle,
} from './conveyor'
import { D_CONVEYOR_RETIRE_CAUSE } from './internal/defaults'
import { Memory } from './memory'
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

/** `retireThis` 的参数：可以只给 cause，也可以传 `{ cause }`。 */
export type RetireThisOptions<C extends string> = Readonly<{
  cause?: RetireCauseOf<C>
}>

/** 退休当前任务；由 helper 绑定到当前任务。 */
export type RetireThis<C extends string> = (
  opts?: RetireThisOptions<C> | RetireCauseOf<C>,
) => RetireResult

function createRetireThis<Payload, ProcessorReturn, C extends string>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  handle: TaskHandle,
  default_cause: RetireCauseOf<C>,
): RetireThis<C> {
  return (opts) => {
    const cause = typeof opts === 'string'
      ? opts
      : (opts?.cause ?? default_cause)
    return con.retireOne(handle, { cause })
  }
}

/** 超时回调收到的上下文。 */
export type TimeoutContext<Payload, C extends string> = Readonly<{
  /** 退休当前任务；等价于对当前任务调用 `retireOne`。 */
  retireThis: RetireThis<C>
  /** 当前任务提交时的 payload。 */
  payload: Payload
  /** 从开始计时到超时触发经过的毫秒数。 */
  elapsed_time: number
}>

function assertTime(time: number) {
  if (!Number.isSafeInteger(time)) {
    throw new TypeError('time should be a safe integer')
  } else if ((time === 0) || (time < -1)) {
    throw new RangeError('time should be -1 or > 0')
  }
}

const $time_memory = Symbol('ConveyorTimer.time')

export type ConveyorTimer = Readonly<{
  readonly [$time_memory]: Memory<number>
  getTime(): number
  reset(ms: number): void
  pause(): void
}>

export function ConveyorTimer(init: number): ConveyorTimer {
  const time = Memory(init, { checker: assertTime })

  return {
    [$time_memory]: time,
    getTime: time.get,
    reset: time.update,
    pause() { time.update(-1) },
  }
}

type RunningTimeout = Readonly<{
  cancel(): void
}>

/**
 * 从调用时刻开始计时，到点调用 onFire；跟随 ConveyorTimer 更新重新计算剩余时间。
 * `-1` 表示停用计时；重新启用时从启用时刻开始计时。
 */
function startTimeout(
  time: ConveyorTimer,
  clock: () => number,
  onFire: (elapsed_time: number) => void,
): RunningTimeout {
  let timer: Timer | undefined
  let stopWatch = () => {}

  function fire() {
    const elapsed_time = timer?.elapsedTime() ?? 0
    timer = undefined
    // Timer 不提供 fired 状态查询；触发后主动退订，避免 Memory 更新重新计时。
    stopWatch()
    onFire(elapsed_time)
  }

  function setTime(total: number) {
    if (total === -1) {
      timer?.cancel()
      timer = undefined
    } else {
      assertTime(total)

      if (timer === undefined) {
        timer = Timer(clock, fire)
        timer.set(total)
      } else {
        timer.set(total)
      }
    }
  }

  setTime(time.getTime())
  stopWatch = time[$time_memory].watch(setTime)

  return {
    cancel() {
      stopWatch()
      timer?.cancel()
      timer = undefined
    },
  }
}

export type ConveyorWithProcessingTimerOptions<
  Payload,
  ProcessorReturn,
  C extends string = any,
> = Readonly<{
  /** 从 processor 开始执行算起的超时计时器。 */
  time: ConveyorTimer
  /** 默认 `onTimeout` 使用的 cause，默认 `'default'`。 */
  retire_cause?: RetireCauseOf<C>
  /** 超时回调；默认对当前任务执行 `retireThis({ cause: retire_cause })`。 */
  onTimeout?: (context: TimeoutContext<Payload, C>) => void
  /** 自定义时间源，默认 `Date.now`。 */
  clock?: () => number
  /** 实际的业务 processor。 */
  processor: Processor<Payload, ProcessorReturn, C>
}>

/**
 * 创建一个带 processing 阶段超时的 Conveyor。
 *
 * 内部创建 Conveyor 实例，因此可以为 onTimeout 绑定当前任务的 retireThis。
 */
export function ConveyorWithProcessingTimer<
  Payload,
  ProcessorReturn,
  C extends string = any,
>(
  options: ConveyorWithProcessingTimerOptions<Payload, ProcessorReturn, C>,
): ConveyorInstance<Payload, ProcessorReturn, C> {
  const retire_cause: RetireCauseOf<C> = options.retire_cause ?? D_CONVEYOR_RETIRE_CAUSE
  const clock = options.clock ?? Date.now
  assertTime(options.time.getTime())

  const onTimeout: (context: TimeoutContext<Payload, C>) => void =
    options.onTimeout ?? (({ retireThis }) => {
      retireThis({ cause: retire_cause })
    })

  let con!: ConveyorInstance<Payload, ProcessorReturn, C>

  const timed_processor: Processor<Payload, ProcessorReturn, C> =
    async (payload, processing_info) => {
      const { handle } = processing_info
      const retireThis = createRetireThis(con, handle, retire_cause)
      const timeout = startTimeout(options.time, clock, elapsed_time => {
        onTimeout({ retireThis, payload, elapsed_time })
      })
      const cancel = () => { timeout.cancel() }

      // 任务无论以 done、failure 还是 retired 结算，都通过 result 取消计时。
      con.getResultByHandle(handle).then(cancel, cancel)

      try {
        return await options.processor(payload, processing_info)
      } finally {
        timeout.cancel()
      }
    }

  con = Conveyor(timed_processor)
  return con
}

export type SendWithTimerOptions<Payload, C extends string> = Readonly<{
  /** 从 `send` 开始算起的超时计时器。 */
  time: ConveyorTimer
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
 * const task = sendWithTimer(con, payload, {
 *   time: ConveyorTimer(1000),
 *   retire_cause: 'timeout',
 * })
 * ```
 */
export function sendWithTimer<
  Payload,
  ProcessorReturn,
  C extends string,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  payload: Payload,
  options: SendWithTimerOptions<Payload, C>,
): SentTask<ConveyorSendResult<ProcessorReturn, C>> {
  const { time } = options
  const retire_cause = options.retire_cause ?? D_CONVEYOR_RETIRE_CAUSE
  const clock = options.clock ?? Date.now
  const onTimeout = options.onTimeout ?? (({ retireThis }) => {
    retireThis({ cause: retire_cause })
  })

  // 先校验再 send，避免参数非法时留下一个已入队的任务。
  assertTime(time.getTime())

  const sent = con.send(payload)

  const retireThis = createRetireThis(con, sent.handle, retire_cause)

  const timeout = startTimeout(time, clock, elapsed_time => {
    onTimeout({ retireThis, payload, elapsed_time })
  })

  const cancel = () => { timeout.cancel() }
  sent.getResult().then(cancel, cancel)

  return sent
}
