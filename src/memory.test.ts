import { Memory, MemoryError, type MemoryOptions, type MemoryValidator } from './memory'
import { Signal } from './signal'

function expectVoid(value: void) {
  expect(value).toBeUndefined()
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Memory', () => {
  test('get 读取当前值，update 返回 undefined', () => {
    const memory = Memory(1)

    expect(memory).toBeTypeOf('object')
    expect(memory.get()).toBe(1)
    expectVoid(memory.update(2))
    expect(memory.get()).toBe(2)

    expectVoid(memory.update(2))
    expect(memory.get()).toBe(2)
  })

  test('支持 undefined / null / falsy 与对象引用', () => {
    const maybe_text = Memory<string | undefined>(undefined)
    expect(maybe_text.get()).toBeUndefined()

    expectVoid(maybe_text.update('text'))
    expect(maybe_text.get()).toBe('text')

    expectVoid(maybe_text.update(undefined))
    expect(maybe_text.get()).toBeUndefined()

    const maybe_number = Memory<number | null>(null)
    expect(maybe_number.get()).toBeNull()

    const zero = Memory(0)
    expect(zero.get()).toBe(0)

    const disabled = Memory(false)
    expect(disabled.get()).toBe(false)

    const initial = { count: 1 }
    const object_memory = Memory(initial)
    expect(object_memory.get()).toBe(initial)

    initial.count = 2
    expect(object_memory.get().count).toBe(2)

    const next = { count: 3 }
    expectVoid(object_memory.update(next))
    expect(object_memory.get()).toBe(next)
  })

  test('多个实例互不影响', () => {
    const a = Memory(1)
    const b = Memory(10)

    expectVoid(a.update(2))
    expect(a.get()).toBe(2)
    expect(b.get()).toBe(10)

    expectVoid(b.update(20))
    expect(a.get()).toBe(2)
    expect(b.get()).toBe(20)
  })

  test('构造时校验初始值，构造过程不触发信号', () => {
    const calls: number[] = []
    const sig = Signal<number>()
    const received: number[] = []

    sig.receive(value => {
      received.push(value)
    })

    const memory = Memory(0, {
      validator(value) {
        calls.push(value)
      },
      sig_updated: sig,
    })

    expect(calls).toEqual([0])
    expect(received).toEqual([])

    expectVoid(memory.update(1))
    expect(calls).toEqual([0, 1])
    expect(received).toEqual([1])
  })

  test('初始值校验失败时抛原错误且不创建实例', () => {
    const error = new Error('invalid initial value')
    const sig = Signal<number>()
    let validator_calls = 0
    let signal_calls = 0

    sig.receive(() => {
      signal_calls += 1
    })

    let caught: unknown = undefined
    try {
      Memory(-1, {
        validator(value) {
          validator_calls += 1
          if (value < 0) {
            throw error
          }
        },
        sig_updated: sig,
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBe(error)
    expect(validator_calls).toBe(1)
    expect(signal_calls).toBe(0)
  })

  test('只有 validator 时每次 update 都校验且不触发通知', () => {
    const calls: number[] = []
    const error = new Error('negative value')
    const memory = Memory(0, {
      validator(value) {
        calls.push(value)
        if (value < 0) {
          throw error
        }
      },
    })

    expect(calls).toEqual([0])
    expectVoid(memory.update(1))
    expect(memory.get()).toBe(1)

    let caught: unknown = undefined
    try {
      memory.update(-1)
    } catch (err) {
      caught = err
    }

    expect(caught).toBe(error)
    expect(memory.get()).toBe(1)
    expect(calls).toEqual([0, 1, -1])
  })

  test('update 校验失败时保持原值且不触发信号', () => {
    const error = new Error('negative value')
    const calls: number[] = []
    const sig = Signal<number>()
    let signal_calls = 0

    sig.receive(() => {
      signal_calls += 1
    })

    const memory = Memory(0, {
      validator(value) {
        calls.push(value)
        if (value < 0) {
          throw error
        }
      },
      sig_updated: sig,
    })

    expect(calls).toEqual([0])

    let caught: unknown = undefined
    try {
      memory.update(-1)
    } catch (err) {
      caught = err
    }

    expect(caught).toBe(error)
    expect(memory.get()).toBe(0)
    expect(signal_calls).toBe(0)
    expect(calls).toEqual([0, -1])

    expectVoid(memory.update(1))
    expect(memory.get()).toBe(1)
    expect(signal_calls).toBe(1)
    expect(calls).toEqual([0, -1, 1])
  })

  test('信号在写入后触发，监听器读到新值；同值更新同样触发', () => {
    const sig = Signal<number>()
    const memory = Memory(0, { sig_updated: sig })
    const seen: Array<readonly [number, number]> = []

    sig.receive(value => {
      seen.push([value, memory.get()] as const)
    })

    expectVoid(memory.update(1))
    expect(seen).toEqual([[1, 1]])

    expectVoid(memory.update(1))
    expect(seen).toEqual([[1, 1], [1, 1]])
  })

  test('信号监听器抛错时 console.warn，且其他监听器继续执行', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const original = new Error('observer failed')
    const sig = Signal<number>()
    const calls: string[] = []

    sig.receive(() => {
      calls.push('first')
      throw original
    })
    sig.receive(() => {
      calls.push('second')
    })

    const memory = Memory(0, { sig_updated: sig })

    expect(() => memory.update(1)).not.toThrow()
    expect(memory.get()).toBe(1)
    expect(calls).toEqual(['first', 'second'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('Memory update signal handler failed:', original)
  })

  test('信号监听器内重入时 console.warn，值已提交', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sig = Signal<number>()
    const memory = Memory(0, { sig_updated: sig })

    sig.receive(value => {
      memory.update(value + 1)
    })

    expect(() => memory.update(1)).not.toThrow()
    expect(memory.get()).toBe(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      'Memory.update reentered from a signal handler:',
      expect.any(MemoryError),
    )
  })

  test('validator 内重入时抛出 MemoryError，值不变', () => {
    let armed = false
    let memory!: Memory<number>

    memory = Memory(0, {
      validator(value) {
        if (armed) {
          memory.update(value + 1)
        }
      },
    })

    armed = true

    let caught: unknown = undefined
    try {
      memory.update(1)
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(MemoryError)
    expect(memory.get()).toBe(0)
  })

  test('类型契约：Readonly、options 与 MemoryError', () => {
    const validator: MemoryValidator<number> = value => {
      if (value < 0) {
        throw new RangeError('negative')
      }
    }
    const options: MemoryOptions<number> = { validator }
    const memory: Memory<number> = Memory(0, options)
    const get: () => number = memory.get

    expect(get()).toBe(0)
    expectVoid(memory.update(1))
    expect(memory.get()).toBe(1)

    const error = new MemoryError('boom')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('MemoryError')
  })
})
