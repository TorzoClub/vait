// __brand 未导出，外部无法构造同名 key，避免结构类型冒充品牌类型。
declare const __brand: unique symbol

/**
 * 结构类型品牌标记。
 *
 * @stability internal
 */
export type Brand<T, Name extends string> = T & {
  readonly [__brand]: Name
}

/**
 * 按引用移除数组中的一个元素。
 *
 * @stability internal
 */
export const removeByItem = <T>(list: T[], remove_item: T) =>
  list.filter((item) => item !== remove_item)

/**
 * 创建非负整数或 Infinity 的校验器。
 *
 * @stability internal
 */
export function CheckNonNegativeLimit(name: string): (value: unknown) => void {
  return (value) => {
    if (typeof value !== 'number') {
      throw new TypeError(`${name} should be a number`)
    }
    if (value === Infinity) {
      return
    }
    if (value < 0 || !Number.isInteger(value)) {
      throw new RangeError(`${name} should be non-negative integer or Infinity`)
    }
  }
}

function removeByIndex<T>(list: T[], index: number) {
  return list.filter((_, idx) => {
    return idx !== index
  })
}

/**
 * 按条件移除数组中的一个元素。
 *
 * @stability internal
 */
export function removeItem<T>(
  list: T[],
  removeCallback: (value: T, index: number, obj: T[]) => boolean
): readonly [number, T[]] {
  const finded_idx = list.findIndex(removeCallback)
  return [finded_idx, (finded_idx === -1) ? list : removeByIndex(list, finded_idx)]
}

/**
 * 读取 WeakMap 项，不存在时创建默认值。
 *
 * @stability internal
 */
export function getWeakMapItem<K extends WeakKey, T>(
  weakmap: WeakMap<K, T>,
  key: K,
  createDefault: () => T
) {
  const weakmap_item = weakmap.get(key)
  if (weakmap_item === undefined) {
    const new_item = createDefault()
    weakmap.set(key, new_item)
    return new_item
  } else {
    return weakmap_item
  }
}

/**
 * WeakMap 项存在时执行回调。
 *
 * @stability internal
 */
export function weakMapItemIfExist<K extends WeakKey, T>(
  weakmap: WeakMap<K, T>,
  key: K,
  ifExistFn: (item: T) => void
) {
  const weakmap_item = weakmap.get(key)
  if (weakmap_item !== undefined) {
    ifExistFn(weakmap_item)
  }
}

/**
 * 包装函数并阻止同步重入。
 *
 * @stability internal
 */
export function ReentrancyGuard<Args extends unknown[], R>(
  constructError: () => Error,
  callback: (...args: Args) => R,
): (...args: Args) => R {
  let entered = false

  return (...args) => {
    if (entered) {
      throw constructError()
    }

    entered = true
    try {
      return callback(...args)
    } finally {
      entered = false
    }
  }
}
