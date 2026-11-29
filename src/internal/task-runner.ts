import { Memory } from '../memory'

type TaskFn<R> = () => Promise<R>

type RunResult<R> =
    | { scene: 'overflow' }
    | { scene: 'resolve', value: R }
    | { scene: 'reject', error: unknown }

type TaskRunner = {
  isFull(): boolean
  setCapacity(n: number): void
  runTask<R>(fn: TaskFn<R>): Promise<RunResult<R>>
}

export function TaskRunner(): TaskRunner {
  const capacity = Memory(1)

  const processing_slots = new Set<Promise<any>>()

  const execFn = <R>(fn: TaskFn<R>) => Promise.resolve().then(fn)

  const isFull = () => processing_slots.size >= capacity.get()

  return {
    isFull,

    setCapacity(new_capacity) {
      if (new_capacity < 0) {
        throw new RangeError('capacity should >= 0')
      } else if (new_capacity !== Infinity && !Number.isInteger(new_capacity)) {
        throw new TypeError('capacity should be integer or Infinity')
      } else {
        capacity.update(new_capacity)
      }
    },

    async runTask(fn) {
      if (isFull()) {
        return { scene: 'overflow' }
      } else {
        const promise = execFn(fn)
        processing_slots.add(promise)
        try {
          const value = await promise
          processing_slots.delete(promise)
          return { scene: 'resolve', value }
        } catch(error) {
          processing_slots.delete(promise)
          return { scene: 'reject', error }
        }
      }
    },
  }
}
