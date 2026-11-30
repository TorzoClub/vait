import { D_EXECUTOR_CAPACITY } from './internal/defaults'
import { TaskScheduler } from './internal/task-scheduler'

export type ExecutorOptions = Readonly<{
  capacity?: number
}>

export type Executor = (<R>(asyncFunc: () => Promise<R>) => Promise<R>) & {
  setCapacity(n: number): void
}

type ExecutorTaskFn = () => Promise<void>

export function Executor(options: ExecutorOptions = {}): Executor {
  const scheduler = TaskScheduler<ExecutorTaskFn>(
    options.capacity ?? D_EXECUTOR_CAPACITY,
    (taskFn, release) => taskFn().then(release)
  )
  return Object.assign(
    function exec<R>(asyncFunc: () => Promise<R>): Promise<R> {
      return new Promise((resolve, reject) => {
        scheduler.enqueue(async () => {
          try { resolve(await asyncFunc()) }
          catch (error) { reject(error) }
        })
      })
    },
    { setCapacity: scheduler.setCapacity }
  )
}
