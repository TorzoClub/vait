import { ReentrancyGuard } from './internal/utils'
import { Reference } from './ref'
import { type Signal } from './signal'

export type MemoryValidator<V> = (v: V) => void

export type MemoryOptions<V> = Readonly<{
  validator?: MemoryValidator<V>
  sig_updated?: Signal<V>
}>

export type Memory<V> = Readonly<{
  get(): V
  update(v: V): void
}>

export class MemoryError extends Error {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = 'MemoryError'
  }
}

const DESC_UPDATE_REENTRY = 'Memory.update cannot be called reentrantly'

function triggerUpdated<V>(sig_updated: Signal<V>, new_val: V): void {
  const result = sig_updated.trigger(new_val)

  if (result.scene === 'has_error') {
    for (const error of result.errors) {
      if (error instanceof MemoryError) {
        console.warn('Memory.update reentered from a signal handler:', error)
      } else {
        console.warn('Memory update signal handler failed:', error)
      }
    }
  }
}

function MakeUpdate<V>(
  ref: Reference<V>,
  { validator, sig_updated }: MemoryOptions<V>,
): (new_val: V) => void {
  if (validator && sig_updated) {
    return (new_val) => {
      validator(new_val)
      ref.mutate(new_val)
      triggerUpdated(sig_updated, new_val)
    }
  } else if (validator) {
    return (new_val) => {
      validator(new_val)
      ref.mutate(new_val)
    }
  } else if (sig_updated) {
    return (new_val) => {
      ref.mutate(new_val)
      triggerUpdated(sig_updated, new_val)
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
  if (opts.validator) {
    opts.validator(init_val)
  }

  const ref = Reference(init_val)
  const update = ReentrancyGuard(
    () => new MemoryError(DESC_UPDATE_REENTRY),
    MakeUpdate(ref, opts),
  )

  return {
    get: ref.get,
    update,
  }
}
