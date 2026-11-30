import {
  type Brand,
  CheckNonNegativeLimit,
  getWeakMapItem,
  ReentrancyGuard,
  removeByItem,
  removeItem,
  weakMapItemIfExist,
} from './utils'

type IsAssignable<From, To> = [From] extends [To] ? true : false
type AssertTrue<T extends true> = T
type AssertFalse<T extends false> = T

type _BrandToString = AssertTrue<IsAssignable<Brand<string, 'A'>, string>>
type _StringToBrand = AssertFalse<IsAssignable<string, Brand<string, 'A'>>>
type _BrandAToB = AssertFalse<IsAssignable<Brand<string, 'A'>, Brand<string, 'B'>>>

// 旧的 __TYPE__ 伪品牌结构不能直接冒充新品牌
type FakeBrandA = string & { __TYPE__: 'A' }
type _FakeToBrand = AssertFalse<IsAssignable<FakeBrandA, Brand<string, 'A'>>>

describe('removeByItem', () => {
  test('移除所有匹配项并保持其余顺序', () => {
    const list = ['a', 'b', 'a', 'c']

    expect(removeByItem(list, 'a')).toEqual(['b', 'c'])
    expect(list).toEqual(['a', 'b', 'a', 'c'])
  })

  test('没有匹配项时返回内容相同的新数组', () => {
    const list = [1, 2, 3]
    const result = removeByItem(list, 4)

    expect(result).toEqual([1, 2, 3])
    expect(result).not.toBe(list)
  })

  test('空数组', () => {
    expect(removeByItem([], 'a')).toEqual([])
  })

  test('按引用移除对象', () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const list = [a, b, a]

    expect(removeByItem(list, a)).toEqual([b])
  })
})

describe('removeItem', () => {
  test('移除第一个匹配项并返回索引', () => {
    const list = ['a', 'b', 'c']

    const [index, result] = removeItem(list, item => item === 'b')

    expect(index).toBe(1)
    expect(result).toEqual(['a', 'c'])
    expect(list).toEqual(['a', 'b', 'c'])
  })

  test('只移除第一个匹配项', () => {
    const list = ['a', 'b', 'a', 'c']

    const [index, result] = removeItem(list, item => item === 'a')

    expect(index).toBe(0)
    expect(result).toEqual(['b', 'a', 'c'])
  })

  test('没有匹配项时返回 -1 与原数组引用', () => {
    const list = [1, 2, 3]

    const [index, result] = removeItem(list, item => item === 4)

    expect(index).toBe(-1)
    expect(result).toBe(list)
  })

  test('空数组返回 -1 与原数组引用', () => {
    const list: number[] = []

    const [index, result] = removeItem(list, () => true)

    expect(index).toBe(-1)
    expect(result).toBe(list)
  })

  test('回调收到 value / index / 原数组', () => {
    const list = ['a', 'b', 'c']
    const callback = vi.fn((value: string, index: number, array: string[]) => {
      expect(array).toBe(list)
      return value === 'b' && index === 1
    })

    const [index] = removeItem(list, callback)

    expect(index).toBe(1)
    expect(callback).toHaveBeenCalledTimes(2)
    expect(callback).toHaveBeenNthCalledWith(1, 'a', 0, list)
    expect(callback).toHaveBeenNthCalledWith(2, 'b', 1, list)
  })
})

describe('getWeakMapItem', () => {
  test('不存在时创建默认值并写回 WeakMap', () => {
    const map = new WeakMap<object, string>()
    const key = {}
    const createDefault = vi.fn(() => 'default')

    const result = getWeakMapItem(map, key, createDefault)

    expect(result).toBe('default')
    expect(createDefault).toHaveBeenCalledTimes(1)
    expect(map.get(key)).toBe('default')
  })

  test('已存在时直接返回，不调用 createDefault', () => {
    const map = new WeakMap<object, number>()
    const key = {}
    map.set(key, 42)
    const createDefault = vi.fn(() => 0)

    expect(getWeakMapItem(map, key, createDefault)).toBe(42)
    expect(createDefault).not.toHaveBeenCalled()
  })

  test('不同 key 使用不同的默认值', () => {
    const map = new WeakMap<object, number>()
    const a = {}
    const b = {}
    let count = 0

    const valueA = getWeakMapItem(map, a, () => ++count)
    const valueB = getWeakMapItem(map, b, () => ++count)

    expect(valueA).toBe(1)
    expect(valueB).toBe(2)
    expect(count).toBe(2)
  })
})

describe('weakMapItemIfExist', () => {
  test('存在时回调收到值', () => {
    const map = new WeakMap<object, string>()
    const key = {}
    map.set(key, 'value')
    const ifExist = vi.fn()

    weakMapItemIfExist(map, key, ifExist)

    expect(ifExist).toHaveBeenCalledTimes(1)
    expect(ifExist).toHaveBeenCalledWith('value')
  })

  test('不存在时不调用回调', () => {
    const map = new WeakMap<object, string>()
    const ifExist = vi.fn()

    weakMapItemIfExist(map, {}, ifExist)

    expect(ifExist).not.toHaveBeenCalled()
  })
})

describe('ReentrancyGuard', () => {
  test('非重入调用透传参数与返回值', () => {
    const guard = ReentrancyGuard<[string, number], string>(
      () => new Error('reentry'),
      (name, count) => `${name}:${count}`,
    )

    expect(guard('a', 1)).toBe('a:1')
  })

  test('重入时抛 create_error 且不执行回调', () => {
    const error = new Error('reentry')
    let calls = 0
    let caught: unknown = undefined

    const guard = ReentrancyGuard<[], void>(() => error, () => {
      calls += 1
      try {
        guard()
      } catch (err) {
        caught = err
      }
    })

    guard()

    expect(calls).toBe(1)
    expect(caught).toBe(error)
  })

  test('回调抛错后重置进入状态', () => {
    const error = new Error('reentry')
    let calls = 0
    const guard = ReentrancyGuard<[boolean], string>(() => error, (should_fail) => {
      calls += 1
      if (should_fail) {
        throw new Error('boom')
      }
      return 'ok'
    })

    expect(() => guard(true)).toThrow('boom')
    expect(guard(false)).toBe('ok')
    expect(calls).toBe(2)
  })
})

describe('CheckNonNegativeLimit', () => {
  const checkLimit = CheckNonNegativeLimit('limit')

  test('接受 0、正整数与 Infinity', () => {
    expect(() => checkLimit(0)).not.toThrow()
    expect(() => checkLimit(1)).not.toThrow()
    expect(() => checkLimit(Infinity)).not.toThrow()
  })

  test('负数与负小数抛 RangeError', () => {
    expect(() => checkLimit(-1)).toThrow(RangeError)
    expect(() => checkLimit(-1.5)).toThrow(RangeError)
    expect(() => checkLimit(-Infinity)).toThrow(RangeError)
  })

  test('非整数与 NaN 抛 RangeError', () => {
    expect(() => checkLimit(1.5)).toThrow(RangeError)
    expect(() => checkLimit(NaN)).toThrow(RangeError)
  })

  test('非 number 值抛 TypeError', () => {
    expect(() => checkLimit('1')).toThrow(TypeError)
    expect(() => checkLimit(null)).toThrow(TypeError)
    expect(() => checkLimit(undefined)).toThrow(TypeError)
  })
})
