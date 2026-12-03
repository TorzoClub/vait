import { D_EXECUTOR_CAPACITY } from './internal/defaults'
import { TaskScheduler } from './internal/task-scheduler'
import { Wait } from './wait'

export type ExecutorOptions = Readonly<{ capacity?: number }>

type TaskFn<R> = (() => Promise<R>) | (() => R)

export type Executor = (<R>(taskFunc: TaskFn<R>) => Promise<R>) & {
  getCapacity(): number
  setCapacity(n: number): void
  allDone(): Promise<void>
}

type SchedulerTaskFn = () => Promise<void>

export function Executor(options: ExecutorOptions = {}): Executor {
  const dones = new Set<() => void>()

  const isDone = () =>
          (scheduler.active() === 0) && (scheduler.pending() === 0)

  const scheduler = TaskScheduler<SchedulerTaskFn>(
    options.capacity ?? D_EXECUTOR_CAPACITY,
    (taskFn, release) => {
      const finish = () => {
        release()

        if (isDone()) {
          const current_dones = [...dones]
          dones.clear()
          current_dones.forEach(done => done())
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
    allDone() {
      const [p, done] = Wait()
      if (isDone()) {
        done()
      } else {
        dones.add(done)
      }
      return p
    },
  })
}
