import { Reference } from './reference'

function expectVoid(value: void) {
  expect(value).toBeUndefined()
}

describe('Reference', () => {
  test('get 读取初值，mutate 返回 undefined 并更新', () => {
    const ref = Reference(1)

    expect(ref.get()).toBe(1)
    expectVoid(ref.mutate(2))
    expect(ref.get()).toBe(2)

    expectVoid(ref.mutate(2))
    expect(ref.get()).toBe(2)
  })

  test('支持 falsy / null / undefined', () => {
    const maybe_text = Reference<string | undefined>(undefined)
    expect(maybe_text.get()).toBeUndefined()

    expectVoid(maybe_text.mutate('text'))
    expect(maybe_text.get()).toBe('text')

    expectVoid(maybe_text.mutate(undefined))
    expect(maybe_text.get()).toBeUndefined()

    const maybe_number = Reference<number | null>(null)
    expect(maybe_number.get()).toBeNull()

    expect(Reference(0).get()).toBe(0)
    expect(Reference(false).get()).toBe(false)
    expect(Reference('').get()).toBe('')
  })

  test('对象按引用保存', () => {
    const initial = { count: 1 }
    const ref = Reference(initial)

    expect(ref.get()).toBe(initial)

    initial.count = 2
    expect(ref.get().count).toBe(2)

    const next = { count: 3 }
    expectVoid(ref.mutate(next))
    expect(ref.get()).toBe(next)
  })

  test('多个实例互不影响', () => {
    const a = Reference(1)
    const b = Reference(10)

    expectVoid(a.mutate(2))
    expect(a.get()).toBe(2)
    expect(b.get()).toBe(10)

    expectVoid(b.mutate(20))
    expect(a.get()).toBe(2)
    expect(b.get()).toBe(20)
  })

  test('解构出的 get / mutate 脱离对象后仍可用', () => {
    const ref = Reference(1)
    const { get, mutate } = ref

    expect(get()).toBe(1)
    expectVoid(mutate(2))
    expect(get()).toBe(2)
  })

  test('Reference.tuple 返回 getter、mutate 与 Reference 实例', () => {
    const [get, mutate, ref] = Reference.tuple(23)

    expect(get()).toBe(23)
    expect(ref.get()).toBe(23)
    expectVoid(mutate(24))
    expect(get()).toBe(24)
    expect(ref.get()).toBe(24)
  })

  test('类型契约：Reference 可直接作为 getter 与 updater 使用', () => {
    const ref: Reference<number> = Reference(1)
    const get: () => number = ref.get
    const mutate: (value: number) => void = ref.mutate

    expect(get()).toBe(1)
    expectVoid(mutate(2))
    expect(get()).toBe(2)
  })
})
