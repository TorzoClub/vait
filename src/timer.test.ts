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
})
