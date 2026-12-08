import { Reference } from './reference'
import { Wait } from './wait'

/**
 * Timer 的状态。
 *
 * @stability stable
 */
export type TimerState = 'idle' | 'running' | 'canceled' | 'fired'

/**
 * 有状态单次定时器实例。
 *
 * @stability stable
 */
export type Timer = Readonly<{
  reset(ms: number): void
  cancel(): void
  countdown(): number
  elapsedTime(): number
}>

function assertTimerDuration(ms: number) {
  if (!Number.isSafeInteger(ms)) {
    throw new TypeError('timer duration should be a safe integer')
  } else if (ms < 0) {
    throw new RangeError('timer duration should >= 0')
  }
}

/**
 * 创建 Timer 实例；需要先调用 `reset(ms)` 才开始计时。
 *
 * @stability stable
 */
export function Timer(
  clock: () => number,
  onTimeout: () => void,
): Timer {
  const [getState, setState] = Reference.tuple<TimerState>('idle')
  const [getStartTime, setStartTime] = Reference.tuple<number>(0)
  const [getTotalTime, setTotalTime] = Reference.tuple<number>(0)
  const [getTimerHandle, setTimerHandle] = Reference.tuple<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [getFrozenElapsedTime, setFrozenElapsedTime] = Reference.tuple<number>(0)
  const [getFrozenCountdown, setFrozenCountdown] = Reference.tuple<number>(0)

  const calcElapsedTime = () => clock() - getStartTime()

  const calcCountdown = () => Math.max(0, getTotalTime() - calcElapsedTime())

  function clearTimer() {
    if (getTimerHandle() !== undefined) {
      clearTimeout(getTimerHandle())
      setTimerHandle(undefined)
    }
  }

  function freeze() {
    switch (getState()) {
      case 'idle':
        setFrozenElapsedTime(0)
        setFrozenCountdown(Infinity)
        break
      case 'running':
        // 只读一次 clock，保证 frozen elapsed / countdown 基于同一时刻。
        const elapsed_time = calcElapsedTime()
        setFrozenElapsedTime(elapsed_time)
        setFrozenCountdown(Math.max(0, getTotalTime() - elapsed_time))
        break
    }
  }

  function fire() {
    if (getState() === 'running') {
      clearTimer()
      freeze()
      setState('fired')
      setFrozenCountdown(0)
      onTimeout()
    }
  }

  function schedule(ms: number) {
    clearTimer()
    setTimerHandle(setTimeout(fire, ms))
  }

  return {
    reset(ms: number) {
      assertTimerDuration(ms)

      switch (getState()) {
        case 'fired':
          throw new Error('Timer has already fired')
        case 'canceled':
        case 'idle':
          // canceled 也可以重新开始，从这次 reset 的时刻重新计时。
          setState('running')
          setStartTime(clock())
          setTotalTime(ms)
          schedule(ms)
          break
        case 'running':
          // running: keep the original start_time, only change the total duration
          setTotalTime(ms)

          if (ms === 0) {
            schedule(0)
          } else {
            const remaining_time = ms - calcElapsedTime()
            if (remaining_time > 0) {
              schedule(remaining_time)
            } else {
              clearTimer()
              fire()
            }
          }
          break
        /* v8 ignore start */
        default:
          // 防御性分支：TimerState 是内部闭合联合类型，正常路径不可达。
          throw new Error(`unknown timer state: ${getState()}`)
        /* v8 ignore stop */
      }
    },
    cancel() {
      if ((getState() !== 'canceled') && (getState() !== 'fired') ) {
        freeze()
        clearTimer()
        setState('canceled')
      }
    },
    countdown() {
      switch (getState()) {
        case 'running':
          return calcCountdown()
        case 'canceled':
          return getFrozenCountdown()
        case 'fired':
          return 0
        case 'idle':
          return Infinity
        /* v8 ignore start */
        default:
          // 防御性分支：TimerState 是内部闭合联合类型，正常路径不可达。
          throw new Error(`unknown timer state: ${getState()}`)
        /* v8 ignore stop */
      }
    },
    elapsedTime() {
      switch (getState()) {
        case 'running':
          return calcElapsedTime()
        case 'canceled':
        case 'fired':
          return getFrozenElapsedTime()
        case 'idle':
          return 0
        /* v8 ignore start */
        default:
          // 防御性分支：TimerState 是内部闭合联合类型，正常路径不可达。
          throw new Error(`unknown timer state: ${getState()}`)
        /* v8 ignore stop */
      }
    },
  }
}

/**
 * Timer 的静态便捷方法。
 *
 * @stability stable
 */
export namespace Timer {
  /**
   * 启动一次计时，返回取消函数。
   *
   * @stability stable
   */
  export function timeout(
    time: number,
    callback: () => any,
  ): () => void {
    const timer = Timer(Date.now, callback)
    timer.reset(time)
    return timer.cancel
  }

  /**
   * 等待指定时间后 resolve。
   *
   * @stability stable
   */
  export function wait(time: number): Promise<void> {
    const [waiting, done] = Wait()
    timeout(time, done)
    return waiting
  }
}
