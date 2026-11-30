import {
  Memory,
  MemoryReenteredError,
  type MemoryChecker,
  type MemoryOptions,
  type MemoryUpdatedCallback,
} from './memory'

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

  test('构造时校验初始值，且不调用 onUpdated', () => {
    const checker_calls: number[] = []
    const updated_calls: number[] = []

    const memory = Memory(0, {
      checker(value) {
        checker_calls.push(value)
      },
      onUpdated(value) {
        updated_calls.push(value)
      },
    })

    expect(checker_calls).toEqual([0])
    expect(updated_calls).toEqual([])

    expectVoid(memory.update(1))
    expect(checker_calls).toEqual([0, 1])
    expect(updated_calls).toEqual([1])
  })

  test('初始值校验失败时抛原错误且不创建实例', () => {
    const error = new Error('invalid initial value')
    let checker_calls = 0
    let updated_calls = 0

    let caught: unknown = undefined
    try {
      Memory(-1, {
        checker(value) {
          checker_calls += 1
          if (value < 0) {
            throw error
          }
        },
        onUpdated() {
          updated_calls += 1
        },
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBe(error)
    expect(checker_calls).toBe(1)
    expect(updated_calls).toBe(0)
  })

  test('只有 checker 时每次 update 都校验且不触发通知', () => {
    const calls: number[] = []
    const error = new Error('negative value')
    const memory = Memory(0, {
      checker(value) {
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

  test('只有 onUpdated 时也会在写入后通知', () => {
    const seen: number[] = []
    const memory = Memory(0, {
      onUpdated(value) {
        seen.push(value)
      },
    })

    expectVoid(memory.update(1))
    expect(seen).toEqual([1])
    expect(memory.get()).toBe(1)
  })

  test('update 校验失败时保持原值且不触发 onUpdated', () => {
    const error = new Error('negative value')
    const calls: number[] = []
    const updated: number[] = []

    const memory = Memory(0, {
      checker(value) {
        calls.push(value)
        if (value < 0) {
          throw error
        }
      },
      onUpdated(value) {
        updated.push(value)
      },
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
    expect(updated).toEqual([])
    expect(calls).toEqual([0, -1])

    expectVoid(memory.update(1))
    expect(memory.get()).toBe(1)
    expect(updated).toEqual([1])
    expect(calls).toEqual([0, -1, 1])
  })

  test('onUpdated 在写入后调用，回调读到新值；同值更新同样触发', () => {
    const seen: Array<readonly [number, number]> = []
    const memory = Memory(0, {
      onUpdated(value) {
        seen.push([value, memory.get()] as const)
      },
    })

    expectVoid(memory.update(1))
    expect(seen).toEqual([[1, 1]])

    expectVoid(memory.update(1))
    expect(seen).toEqual([[1, 1], [1, 1]])
  })

  test('watch 订阅后续更新，返回的函数可取消订阅', () => {
    const memory = Memory(0)
    const seen_a: number[] = []
    const seen_b: number[] = []

    const cancel_a = memory.watch(value => { seen_a.push(value) })
    memory.watch(value => { seen_b.push(value) })

    expectVoid(memory.update(1))
    expect(seen_a).toEqual([1])
    expect(seen_b).toEqual([1])

    // watch 不会立刻回调当前值
    expect(seen_a).toEqual([1])

    cancel_a()
    expectVoid(memory.update(2))
    expect(seen_a).toEqual([1])
    expect(seen_b).toEqual([1, 2])

    // 重复取消无副作用
    expect(() => cancel_a()).not.toThrow()
  })

  test('watch 的回调抛错时 console.warn，不影响其它监听器', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const original = new Error('watcher failed')
    const memory = Memory(0)
    const seen: number[] = []

    memory.watch(() => { throw original })
    memory.watch(value => { seen.push(value) })

    expect(() => memory.update(1)).not.toThrow()
    expect(memory.get()).toBe(1)
    expect(seen).toEqual([1])
    expect(warn).toHaveBeenCalledWith('Memory onUpdated callback failed:', original)
  })

  test('watch 与构造选项 onUpdated 都会收到通知', () => {
    const from_options: number[] = []
    const memory = Memory(0, {
      onUpdated(value) { from_options.push(value) },
    })
    const from_watch: number[] = []
    memory.watch(value => { from_watch.push(value) })

    expectVoid(memory.update(1))
    expect(from_options).toEqual([1])
    expect(from_watch).toEqual([1])
  })

  test('onUpdated 抛错时 console.warn，值已提交且外层 update 不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const original = new Error('callback failed')

    const memory = Memory(0, {
      onUpdated() {
        throw original
      },
    })

    expect(() => memory.update(1)).not.toThrow()
    expect(memory.get()).toBe(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      'Memory onUpdated callback failed:',
      original,
    )
  })

  test('onUpdated 内重入 update 时抛出 MemoryReenteredError，值已提交', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let reenter = true
    let memory!: Memory<number>

    memory = Memory(0, {
      onUpdated(value) {
        if (reenter) memory.update(value + 1)
      },
    })

    expect(() => memory.update(1)).toThrow(MemoryReenteredError)
    expect(memory.get()).toBe(1)
    expect(warn).not.toHaveBeenCalled()

    reenter = false
    expect(() => memory.update(2)).not.toThrow()
    expect(memory.get()).toBe(2)
  })

  test('checker 内重入时抛出 MemoryReenteredError，值不变', () => {
    let armed = false
    let memory!: Memory<number>

    memory = Memory(0, {
      checker(value) {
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

    expect(caught).toBeInstanceOf(MemoryReenteredError)
    expect(memory.get()).toBe(0)
  })

  test('类型契约：Readonly、options、onUpdated 与 Memory 错误', () => {
    const checker: MemoryChecker<number> = value => {
      if (value < 0) {
        throw new RangeError('negative')
      }
    }
    const onUpdated: MemoryUpdatedCallback<number> = value => {
      expect(value).toBeGreaterThanOrEqual(0)
    }
    const options: MemoryOptions<number> = { checker, onUpdated }
    const memory: Memory<number> = Memory(0, options)
    const get: () => number = memory.get

    expect(get()).toBe(0)
    expectVoid(memory.update(1))
    expect(memory.get()).toBe(1)

    const reentered = new MemoryReenteredError('reentered')
    expect(reentered).toBeInstanceOf(Error)
    expect(reentered.name).toBe('MemoryReenteredError')
  })
})
