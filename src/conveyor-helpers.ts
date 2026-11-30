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

/**
 * 超时时间：`-1` 表示不超时，正数为固定毫秒数；也可以传可实时修改的 `Memory<number>`。
 * 每次从 `-1` 恢复时都从恢复时刻重新开始计时；`0` 和 `Infinity` 不接受。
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
  } else if ((time === 0) || (time < -1)) {
    throw new RangeError('time should be -1 or > 0')
  }
}

type RunningTimeout = Readonly<{
  cancel(): void
}>

/**
 * 从调用时刻开始计时，到点调用 onFire；跟随 `Memory` 更新重新计算剩余时间。
 * `-1` 表示停用计时；重新启用时从启用时刻开始计时。
 */
function startTimeout(
  time: TimeValue,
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

  setTime(readTime(time))

  if (typeof time !== 'number') {
    // 只订阅一次；fire / cancel 时退订，不依赖额外 fired / stopped 标志。
    stopWatch = time.watch(new_time => { setTime(new_time) })
  }

  return {
    cancel() {
      stopWatch()
      timer?.cancel()
      timer = undefined
    },
  }
}

export type ProcessorWithTimerOptions<
  Payload,
  ProcessorReturn,
  C extends string = any,
> = Readonly<{
  /** 从 processor 开始执行算起的超时时间；`-1` 表示不超时，`0` 不接受。 */
  time: TimeValue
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
 * 给 processor 加上「执行超时」：processor 开始执行时启动计时，超时后调用
 * `onTimeout(context)`；processor 结束、抛错或任务被 retire 时自动取消计时。
 *
 * 返回 cause 类型为 `C` 的 processor；`C` 应与目标 `Conveyor` 的 cause 泛型一致。
 * 未显式指定 `C` 时默认 `any`，方便无类型的快速使用。
 *
 * ```ts
 * const con = Conveyor<number, void, 'timeout'>(ProcessorWithTimer({
 *   time: Memory(3000),
 *   retire_cause: 'timeout',
 *   async processor(payload, { retire_signal }) { ... },
 * }))
 * ```
 *
 * 计时只覆盖 processing 阶段；需要从 `send` 开始计时（含 waiting 阶段）时使用
 * {@link sendWithTimer}。
 */
export function ProcessorWithTimer<
  Payload,
  ProcessorReturn,
  C extends string = any,
>(
  options: ProcessorWithTimerOptions<Payload, ProcessorReturn, C>,
): Processor<Payload, ProcessorReturn, C> {
  const { time, processor } = options
  const retire_cause: RetireCauseOf<C> = options.retire_cause ?? D_CONVEYOR_RETIRE_CAUSE
  const clock = options.clock ?? Date.now
  const onTimeout = options.onTimeout ?? (({ retireThis }) => {
    retireThis({ cause: retire_cause })
  })

  const initial_time = readTime(time)
  assertTime(initial_time)

  const timedProcessor: Processor<Payload, ProcessorReturn, C> =
    async (payload, processing_info) => {
      const { handle, retireThis, getResultByHandle } = processing_info
      const timeout = startTimeout(time, clock, elapsed_time => {
        onTimeout({ retireThis, payload, elapsed_time })
      })
      const cancel = () => { timeout.cancel() }

      // 任务无论以 done、failure 还是 retired 结算，都通过 result 取消计时。
      getResultByHandle(handle).then(cancel, cancel)

      try {
        return await processor(payload, processing_info)
      } finally {
        timeout.cancel()
      }
    }

  return timedProcessor
}

export type SendWithTimerOptions<Payload, C extends string> = Readonly<{
  /** 从 `send` 开始算起的超时时间；`-1` 表示不超时，`0` 不接受。 */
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
 * const task = sendWithTimer(con, payload, {
 *   time: Memory(1000),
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
  const initial_time = readTime(time)
  assertTime(initial_time)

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
