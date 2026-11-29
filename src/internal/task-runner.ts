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

function checkCapacity(capacity: number) {
  if (capacity < 0) {
    throw new RangeError('capacity should >= 0')
  } else if (capacity !== Infinity && !Number.isInteger(capacity)) {
    throw new TypeError('capacity should be integer or Infinity')
  }
}

export function TaskRunner(): TaskRunner {
  const capacity = Memory(1, {
    checker: checkCapacity
  })

  const processing_slots = new Set<Promise<any>>()

  const execFn = <R>(fn: TaskFn<R>) => Promise.resolve().then(fn)

  const isFull = () => processing_slots.size >= capacity.get()

  return {
    isFull,

    setCapacity: capacity.update,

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
