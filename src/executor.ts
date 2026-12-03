import { D_EXECUTOR_CAPACITY } from './internal/defaults'
import { TaskScheduler } from './internal/task-scheduler'
import { Wait } from './wait'

export type ExecutorOptions = Readonly<{ capacity?: number }>

type TaskFn<R> = (() => Promise<R>) | (() => R)

export type Executor = (<R>(taskFunc: TaskFn<R>) => Promise<R>) & {
  getCapacity(): number
  setCapacity(n: number): void
  waitIdle(): Promise<void>
}

type SchedulerTaskFn = () => Promise<void>

export function Executor(options: ExecutorOptions = {}): Executor {
  const idle_waiters = new Set<() => void>()

  const isIdle = () =>
          (scheduler.active() === 0) && (scheduler.pending() === 0)

  const scheduler = TaskScheduler<SchedulerTaskFn>(
    options.capacity ?? D_EXECUTOR_CAPACITY,
    (taskFn, release) => {
      const finish = () => {
        release()

        if (isIdle()) {
          const current_idle_waiters = [...idle_waiters]
          idle_waiters.clear()
          current_idle_waiters.forEach(done => done())
        }
      }

      taskFn().then(finish, finish)
    }
  )

  function exec<R>(taskFunc: TaskFn<R>): Promise<R> {
    return new Promise((resolve, reject) => {
      scheduler.enqueue(async () => {
        try { resolve(await taskFunc()) }
        catch (error) { reject(error) }
      })
    })
  }

  return Object.assign(exec, {
    getCapacity: scheduler.getCapacity,
    setCapacity: scheduler.setCapacity,
    waitIdle() {
      const [p, done] = Wait()
      if (isIdle()) {
        done()
      } else {
        idle_waiters.add(done)
      }
      return p
    },
  })
}
