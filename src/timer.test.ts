import { Timer } from './timer'

describe('Timer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('idle：countdown 为 Infinity，elapsedTime 为 0', () => {
    const timer = Timer(Date.now, () => {})

    expect(timer.countdown()).toBe(Infinity)
    expect(timer.elapsedTime()).toBe(0)
  })

  test('idle 时 cancel：冻结 Infinity / 0，之后可以 reset', () => {
    const timer = Timer(Date.now, () => {})

    timer.cancel()

    expect(timer.countdown()).toBe(Infinity)
    expect(timer.elapsedTime()).toBe(0)
    expect(() => timer.reset(100)).not.toThrow()
  })

  test('reset 后按经过时间计算 countdown / elapsedTime', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(40)

    expect(timer.elapsedTime()).toBe(40)
    expect(timer.countdown()).toBe(60)
    expect(onTimeout).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(60)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.elapsedTime()).toBe(100)
    expect(timer.countdown()).toBe(0)
  })

  test('第二次 reset 保留原起点，只改总时长', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(30)
    timer.reset(200)

    expect(timer.elapsedTime()).toBe(30)
    expect(timer.countdown()).toBe(170)

    await vi.advanceTimersByTimeAsync(170)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.elapsedTime()).toBe(200)
    expect(timer.countdown()).toBe(0)
  })

  test('reset(0) 触发 0ms 定时器', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(0)
    await vi.advanceTimersByTimeAsync(1)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.countdown()).toBe(0)
  })

  test('running 时 reset(0) 会重挂 0ms 定时器', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(10)
    timer.reset(0)

    expect(timer.elapsedTime()).toBe(10)
    expect(timer.countdown()).toBe(0)

    await vi.advanceTimersByTimeAsync(1)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.countdown()).toBe(0)
  })

  test('cancel 冻结 elapsedTime / countdown，之后 reset 可重新开始', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(20)
    timer.cancel()

    expect(timer.elapsedTime()).toBe(20)
    expect(timer.countdown()).toBe(80)

    await vi.advanceTimersByTimeAsync(100)

    expect(onTimeout).not.toHaveBeenCalled()
    expect(timer.elapsedTime()).toBe(20)
    expect(timer.countdown()).toBe(80)

    timer.reset(100)
    expect(timer.elapsedTime()).toBe(0)
    expect(timer.countdown()).toBe(100)

    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  test('重复 cancel 是幂等的，冻结值不变且之后仍可 reset', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(20)
    timer.cancel()

    const elapsed = timer.elapsedTime()
    const countdown = timer.countdown()

    timer.cancel()

    expect(timer.elapsedTime()).toBe(elapsed)
    expect(timer.countdown()).toBe(countdown)
    expect(timer.elapsedTime()).toBe(20)
    expect(timer.countdown()).toBe(80)

    timer.reset(100)
    expect(timer.elapsedTime()).toBe(0)
    expect(timer.countdown()).toBe(100)

    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  test('fired 之后 cancel 是 no-op，不改变冻结值', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(100)

    const elapsed = timer.elapsedTime()
    const countdown = timer.countdown()

    timer.cancel()

    expect(timer.elapsedTime()).toBe(elapsed)
    expect(timer.countdown()).toBe(countdown)
    expect(timer.elapsedTime()).toBe(100)
    expect(timer.countdown()).toBe(0)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(() => timer.reset(100)).toThrow(Error)
  })

  test('onTimeout 之后 elapsedTime / countdown 冻结，reset 报错', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(100)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.countdown()).toBe(0)
    expect(timer.elapsedTime()).toBe(100)
    expect(() => timer.reset(100)).toThrow(Error)

    await vi.advanceTimersByTimeAsync(100)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  test('参数校验：只接受非负安全整数', () => {
    const timer = Timer(Date.now, () => {})

    expect(() => timer.reset(-1)).toThrow(RangeError)
    expect(() => timer.reset(1.5)).toThrow(TypeError)
    expect(() => timer.reset(NaN)).toThrow(TypeError)
    expect(() => timer.reset(Infinity)).toThrow(TypeError)
    expect(() => timer.reset(Number.MAX_SAFE_INTEGER + 1)).toThrow(TypeError)
  })

  test('running 时 reset 到已经流逝的时长会立即触发 onTimeout', async () => {
    const onTimeout = vi.fn()
    const timer = Timer(Date.now, onTimeout)

    timer.reset(100)
    await vi.advanceTimersByTimeAsync(60)
    timer.reset(50)

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(timer.elapsedTime()).toBe(60)
    expect(timer.countdown()).toBe(0)
    expect(() => timer.reset(100)).toThrow(Error)
  })

  test('cancel 后已排队的旧 timeout 回调不会触发 onTimeout', () => {
    vi.useRealTimers()
    let scheduled: (() => void) | undefined
    const set_timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: () => void,
    ) => {
      scheduled = fn
      return 0 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout)
    const clear_timeout = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    const on_timeout = vi.fn()

    try {
      const timer = Timer(() => 0, on_timeout)
      timer.reset(10)
      timer.cancel()

      expect(scheduled).toBeTypeOf('function')
      scheduled!()
      expect(on_timeout).not.toHaveBeenCalled()
    } finally {
      set_timeout.mockRestore()
      clear_timeout.mockRestore()
    }
  })

  test('cancel 时只读一次 clock，frozen elapsed / countdown 来自同一时刻', () => {
    let now = 0
    const timer = Timer(() => now++, () => {})

    timer.reset(100)
    now = 50
    timer.cancel()

    expect(timer.elapsedTime()).toBe(50)
    expect(timer.countdown()).toBe(50)
  })

  test('使用注入的 clock 计算 elapsed / countdown', () => {
    let now = 1000
    const timer = Timer(() => now, () => {})

    timer.reset(100)
    now += 40

    expect(timer.elapsedTime()).toBe(40)
    expect(timer.countdown()).toBe(60)

    timer.cancel()
    now += 1000

    expect(timer.elapsedTime()).toBe(40)
    expect(timer.countdown()).toBe(60)
  })

  test('首次 reset 使用注入的假时钟不会同步触发（idle 分支不落入 running）', () => {
    let now = 0
    const clock = () => (now += 10)
    const onTimeout = vi.fn()
    const timer = Timer(clock, onTimeout)

    timer.reset(5)

    // 修复前：idle 分支会继续落入 running 分支，发现已“超时”并在 reset 内同步 fire
    expect(onTimeout).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })
  test('Timer.timeout 到点调用 callback，并返回可取消函数', async () => {
    const callback = vi.fn()
    const cancel = Timer.timeout(100, callback)

    expect(cancel).toBeTypeOf('function')
    expect(callback).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(99)
    expect(callback).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(() => cancel()).not.toThrow()
  })

  test('Timer.timeout 的 cancel 会阻止 callback', async () => {
    const callback = vi.fn()
    const cancel = Timer.timeout(100, callback)

    cancel()
    await vi.advanceTimersByTimeAsync(100)

    expect(callback).not.toHaveBeenCalled()
  })

  test('Timer.timeout 非法时间同步抛错', () => {
    expect(() => Timer.timeout(-1, () => {})).toThrow(RangeError)
    expect(() => Timer.timeout(Infinity, () => {})).toThrow(TypeError)
  })

  test('Timer.wait 在指定时间后 resolve', async () => {
    let done = false
    const waiting = Timer.wait(100).then(() => { done = true })

    await vi.advanceTimersByTimeAsync(99)
    expect(done).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await waiting
    expect(done).toBe(true)
  })

  test('Timer.wait 非法时间同步抛错', () => {
    expect(() => Timer.wait(-1)).toThrow(RangeError)
    expect(() => Timer.wait(NaN)).toThrow(TypeError)
  })

})
