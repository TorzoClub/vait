import {
  Signal,
  SignalError,
  type SignalErrorScene,
} from './signal'

test('Signal', () => {
  const obj = Signal()
  expect(typeof obj).toBe('object')
})

test('SignalError 契约：name / scene / cause', () => {
  const cause = new Error('cause')
  const error = new SignalError({
    scene: 'reentrancy',
    message: 'boom',
    cause,
  })
  const scene: SignalErrorScene = error.scene

  expect(error).toBeInstanceOf(Error)
  expect(error.name).toBe('SignalError')
  expect(error.message).toBe('boom')
  expect(scene).toBe('reentrancy')
  expect(error.cause).toBe(cause)
})

test('Signal trigger', () => {
  const sig = Signal<void>()

  let __val__ = 0
  sig.receive(() => {
    __val__ = 999
  })
  expect(sig.trigger()).toEqual({ scene: 'done' })

  expect(__val__).toBe(999)
})

test('Signal trigger queue', () => {
  const sig = Signal<void>()

  let __val__ = 0

  sig.receive(() => {
    __val__ = 1
  })
  sig.receive(() => {
    expect(__val__).toBe(1)
    __val__ = 2
  })
  sig.receive(() => {
    expect(__val__).toBe(2)
    __val__ = 3
  })
  sig.receive(() => {
    expect(__val__).toBe(3)
    __val__ = 4
  })

  expect(sig.trigger()).toEqual({ scene: 'done' })
})

test('Signal trigger 收集全部错误并继续执行后续监听器', () => {
  const sig = Signal<void>()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  const first_error = new Error('first failure')
  const second_error = new Error('second failure')
  const calls: string[] = []

  sig.receive(() => {
    calls.push('first')
    throw first_error
  })
  sig.receive(() => {
    calls.push('second')
    throw second_error
  })
  sig.receive(() => {
    calls.push('third')
  })

  const result = sig.trigger()

  expect(calls).toEqual(['first', 'second', 'third'])
  expect(result).toEqual({
    scene: 'has_error',
    errors: [first_error, second_error],
  })
  if (result.scene === 'has_error') {
    expect(result.errors[0]).not.toBeInstanceOf(SignalError)
  }
  expect(warn).not.toHaveBeenCalled()

  warn.mockRestore()
})

test('Signal triggerWithFailfast 遇到第一个错误即停止', () => {
  const sig = Signal<void>()
  const error = new Error('first failure')
  const calls: string[] = []

  sig.receive(() => {
    calls.push('first')
    throw error
  })
  sig.receive(() => {
    calls.push('second')
  })

  const result = sig.triggerWithFailfast()

  expect(calls).toEqual(['first'])
  expect(result).toEqual({ scene: 'has_error', errors: [error] })
})

test('Signal triggerWithFailfast 没有错误时返回 done', () => {
  const sig = Signal<void>()
  let called = 0

  sig.receive(() => {
    called += 1
  })

  expect(sig.triggerWithFailfast()).toEqual({ scene: 'done' })
  expect(called).toBe(1)
})

test('监听器内再次 trigger 会被重入保护，错误进入 result 且其他监听器继续', () => {
  const sig = Signal<void>()
  const calls: string[] = []

  sig.receive(() => {
    calls.push('first')
    sig.trigger()
  })
  sig.receive(() => {
    calls.push('second')
  })

  const result = sig.trigger()

  expect(calls).toEqual(['first', 'second'])
  expect(result.scene).toBe('has_error')
  if (result.scene === 'has_error') {
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toBeInstanceOf(SignalError)
    if (result.errors[0] instanceof SignalError) {
      expect(result.errors[0].name).toBe('SignalError')
      expect(result.errors[0].scene).toBe('reentrancy')
    }
  }
})

test('监听器内调用 triggerWithFailfast 同样被重入保护', () => {
  const sig = Signal<void>()
  let calls = 0

  sig.receive(() => {
    calls += 1
    sig.triggerWithFailfast()
  })

  const result = sig.trigger()

  expect(calls).toBe(1)
  expect(result.scene).toBe('has_error')
  if (result.scene === 'has_error') {
    expect(result.errors[0]).toBeInstanceOf(SignalError)
    if (result.errors[0] instanceof SignalError) {
      expect(result.errors[0].scene).toBe('reentrancy')
    }
  }
})

test('triggerWithFailfast 内重入时停止后续监听器', () => {
  const sig = Signal<void>()
  const calls: string[] = []

  sig.receive(() => {
    calls.push('first')
    sig.trigger()
  })
  sig.receive(() => {
    calls.push('second')
  })

  const result = sig.triggerWithFailfast()

  expect(calls).toEqual(['first'])
  expect(result.scene).toBe('has_error')
  if (result.scene === 'has_error') {
    expect(result.errors[0]).toBeInstanceOf(SignalError)
    if (result.errors[0] instanceof SignalError) {
      expect(result.errors[0].scene).toBe('reentrancy')
    }
  }
})

test('Signal receive() return value', () => {
  const sig = Signal()

  let __val__ = 0
  const handler = () => {
    __val__ = 999
  }
  const cancel = sig.receive(handler)
  sig.trigger()
  expect(__val__).toBe(999)

  cancel()
  __val__ = 0
  sig.trigger()
  expect(__val__).toBe(0)
})

test('Signal receive 不允许重复注册同一个函数', () => {
  const sig = Signal()
  let calls = 0
  const handler = () => {
    calls += 1
  }

  sig.receive(handler)
  let duplicate_error: unknown
  try {
    sig.receive(handler)
  } catch (error) {
    duplicate_error = error
  }

  expect(duplicate_error).toBeInstanceOf(SignalError)
  if (duplicate_error instanceof SignalError) {
    expect(duplicate_error.name).toBe('SignalError')
    expect(duplicate_error.scene).toBe('duplicate_handler')
  }

  sig.trigger()
  expect(calls).toBe(1)

  sig.cancelReceive(handler)
  expect(() => sig.receive(handler)).not.toThrow()
})

test('Signal receive 允许注册不同函数', () => {
  const sig = Signal()
  const first = vi.fn()
  const second = vi.fn()

  sig.receive(first)
  expect(() => sig.receive(second)).not.toThrow()

  sig.trigger()
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(1)
})

test('Signal cancelReceive()', () => {
  const sig = Signal<void>()

  let __val__ = 0
  const handler = () => {
    __val__ = 999
  }
  sig.receive(handler)
  sig.trigger()
  expect(__val__).toBe(999)

  sig.cancelReceive(handler)
  __val__ = 0
  sig.trigger()
  expect(__val__).toBe(0)
})

test('Signal cancelReceive() other func', () => {
  const sig = Signal<void>()

  let __val__ = 0
  const handler = () => {
    __val__ = 999
  }

  sig.receive(handler)
  sig.cancelReceive(handler)

  const otherFn = () => {}
  sig.cancelReceive(otherFn)

  sig.trigger()

  expect(__val__).toBe(0)
})

test('Signal cancelReceive() queue', () => {
  const sig = Signal<void>()

  let __val__ = 0
  const handler = () => {
    __val__ = 999
  }
  sig.receive(handler)
  sig.receive(() => {
    expect(__val__).toBe(0)
  })
  sig.receive(() => {
    __val__ = 3
  })

  sig.cancelReceive(handler)
  sig.trigger()

  expect(__val__).toBe(3)
})

test('Signal isEmpty()', () => {
  const sig = Signal()
  expect(sig.isEmpty()).toBe(true)

  sig.receive(() => {})
  expect(sig.isEmpty()).toBe(false)
})

test('Signal a large quantity handlers', () => {
  const sig = Signal()
  let l = -100
  let c = 0
  const HANDLER_NUMBER = 10_000
  for (let i = 0; i < HANDLER_NUMBER; ++i) {
    sig.receive(() => {
      c += 1
      l = i
    })
  }
  expect(sig.trigger()).toEqual({ scene: 'done' })
  expect(l).toBe(HANDLER_NUMBER - 1)
  expect(c).toBe(HANDLER_NUMBER)
})

test('Signal a large quantity error handlers', async () => {
  const sig = Signal()
  let l = -100
  let c = 0
  const HANDLER_NUMBER = 10_000
  for (let i = 0; i < HANDLER_NUMBER; ++i) {
    sig.receive(() => {
      c += 1
      l = i
      throw new Error('test')
    })
  }

  const waiting = Signal.wait(sig)

  const result = sig.trigger()

  await waiting

  expect(result.scene).toBe('has_error')
  if (result.scene === 'has_error') {
    expect(result.errors).toHaveLength(HANDLER_NUMBER)
  }
  expect(l).toBe(HANDLER_NUMBER - 1)
  expect(c).toBe(HANDLER_NUMBER)
})

test('Signal.once', async () => {
  const sig = Signal<9>()
  let call_count = 0
  Signal.once(sig, (p) => {
    call_count += 1
    expect(p).toBe(9)
  })
  sig.trigger(9)
  expect(call_count).toBe( 1 )
  sig.trigger(9)
  expect(call_count).toBe( 1 )
  sig.trigger(9)
  expect(call_count).toBe( 1 )
})

test('Signal.wait', async () => {
  {
    const sig = Signal()
    const p = Signal.wait(sig)
    sig.trigger()
    await p
  }
  {
    const sig = Signal<1>()
    const p = Signal.wait(sig)
    sig.trigger( 1 )
    expect( await p ).toBe( 1 )
  }
})
