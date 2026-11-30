import { TaskScheduler } from './internal/task-scheduler'

export type ExecutorOptions = Readonly<{
  capacity?: number
}>

export type Executor = (<R>(taskFunc: () => Promise<R>) => Promise<R>) & {
  setCapacity(n: number): void
}

type ExecutorTask = {
  run(): Promise<void>
}

export function Executor(options: ExecutorOptions = {}): Executor {
  const { capacity = 1 } = options

  const scheduler = TaskScheduler<ExecutorTask>(capacity, (task, release) => {
    task.run().then(release)
  })

  function exec<R>(taskFunc: () => Promise<R>): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      scheduler.enqueue({
        async run() {
          try {
            resolve(await taskFunc())
          } catch (error) {
            reject(error)
          }
        },
      })
    })
  }

  return Object.assign(exec, {
    setCapacity(n: number) {
      scheduler.setCapacity(n)
    },
  })
}
