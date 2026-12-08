import { ReentrancyGuard } from './internal/utils'
import { Reference } from './reference'

/**
 * Memory 写入前的校验函数。
 *
 * @stability stable
 */
export type MemoryChecker<V> = (v: V) => void

/**
 * Memory 更新成功后的回调。
 *
 * @stability stable
 */
export type MemoryUpdatedCallback<V> = (new_value: V) => void

/**
 * Memory 的构造选项。
 *
 * @stability stable
 */
export type MemoryOptions<V> = Readonly<{
  checker?: MemoryChecker<V>
  onUpdated?: MemoryUpdatedCallback<V>
}>

/**
 * 带校验、更新通知和重入保护的观察状态。
 *
 * @stability stable
 */
export type Memory<V> = Readonly<{
  get(): V
  update(v: V): void
  /** 订阅后续更新，返回取消订阅函数；不会立刻回调当前值。 */
  watch(onUpdated: MemoryUpdatedCallback<V>): () => void
}>

/**
 * Memory 更新期间发生重入时抛出的错误。
 *
 * @stability stable
 */
export class MemoryReenteredError extends Error {
  name: string = 'MemoryReenteredError'
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = 'MemoryReenteredError'
  }
}

const DESC_UPDATE_REENTRY = 'Memory.update cannot be called reentrantly'

function notifyUpdated<V>(
  onUpdated: MemoryUpdatedCallback<V>,
  new_val: V,
): void {
  try {
    onUpdated(new_val)
  } catch (error) {
    if (error instanceof MemoryReenteredError) {
      throw error
    } else {
      console.warn('Memory onUpdated callback failed:', error)
    }
  }
}

function MakeUpdate<V>(
  ref: Reference<V>,
  { checker, onUpdated }: MemoryOptions<V>,
): (new_val: V) => void {
  if (checker && onUpdated) {
    return (new_val) => {
      checker(new_val)
      ref.mutate(new_val)
      notifyUpdated(onUpdated, new_val)
    }
  } else if (checker) {
    return (new_val) => {
      checker(new_val)
      ref.mutate(new_val)
    }
  } else if (onUpdated) {
    return (new_val) => {
      ref.mutate(new_val)
      notifyUpdated(onUpdated, new_val)
    }
  } else {
    return (new_val) => {
      ref.mutate(new_val)
    }
  }
}

/**
 * 创建 Memory；构造时会先用 checker 校验初始值。
 *
 * @stability stable
 */
export function Memory<V>(
  init_val: V,
  opts: MemoryOptions<V> = {},
): Memory<V> {
  if (opts.checker) { opts.checker(init_val) }

  const ref = Reference(init_val)
  const watchers = new Set<MemoryUpdatedCallback<V>>()
  const apply_update = MakeUpdate(ref, opts)

  return {
    get: ref.get,
    update: ReentrancyGuard(
      () => new MemoryReenteredError(DESC_UPDATE_REENTRY),
      (new_val: V) => {
        apply_update(new_val)
        // 快照后再通知，允许监听器在回调里取消订阅。
        for (const watcher of [...watchers]) {
          notifyUpdated(watcher, new_val)
        }
      },
    ),
    watch(onUpdated) {
      watchers.add(onUpdated)
      return () => { watchers.delete(onUpdated) }
    },
  }
}
