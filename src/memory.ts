import { ReentrancyGuard } from './internal/utils'
import { Reference } from './reference'

export type MemoryChecker<V> = (v: V) => void

export type MemoryUpdatedCallback<V> = (new_value: V) => void

export type MemoryOptions<V> = Readonly<{
  checker?: MemoryChecker<V>
  onUpdated?: MemoryUpdatedCallback<V>
}>

export type Memory<V> = Readonly<{
  get(): V
  update(v: V): void
  /** 订阅后续更新，返回取消订阅函数；不会立刻回调当前值。 */
  watch(onUpdated: MemoryUpdatedCallback<V>): () => void
}>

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
