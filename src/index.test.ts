import {
  cleanupConveyor,
  Memory,
  MemoryReenteredError,
  nextMicrotask,
  Reference,
  Signal,
  SignalDuplicateHandlerError,
  SignalReentrancyError,
  type MemoryOptions,
  type MemoryChecker,
  type TriggerResult,
} from './index'
import { Memo, Queue, timeout as legacy_timeout } from './legacy'
import * as main from './index'

describe('public entry', () => {
  test('Legacy 不再从主入口导出', () => {
    expect('Queue' in main).toBe(false)
    expect('Memo' in main).toBe(false)
    expect('timeout' in main).toBe(false)
    expect(typeof legacy_timeout).toBe('function')
  })

  test('导出稳定入口与 Legacy 入口', () => {
    const ref: Reference<number> = Reference(1)
    expect(ref.get()).toBe(1)
    ref.mutate(2)
    expect(ref.get()).toBe(2)

    const [get_ref, mutate_ref] = Reference.tuple(3)
    expect(get_ref()).toBe(3)
    mutate_ref(4)
    expect(get_ref()).toBe(4)

    const checker: MemoryChecker<number> = value => {
      if (value < 0) {
        throw new RangeError('negative')
      }
    }
    const options: MemoryOptions<number> = { checker }
    const memory: Memory<number> = Memory(5, options)
    memory.update(6)
    expect(memory.get()).toBe(6)

    expect(new MemoryReenteredError('reentered')).toBeInstanceOf(MemoryReenteredError)
    expect(Memo(0)[0]()).toBe(0)
    expect(typeof Queue).toBe('function')

    const sig = Signal<number>()
    let received = 0
    sig.receive(value => {
      received = value
    })
    const result: TriggerResult = sig.trigger(7)
    expect(result).toEqual({ scene: 'done' })
    expect(received).toBe(7)
    expect(new SignalReentrancyError('boom')).toBeInstanceOf(Error)
    expect(new SignalDuplicateHandlerError('duplicate')).toBeInstanceOf(Error)
    expect(typeof nextMicrotask).toBe('function')
  })
})
