import { D_EXECUTOR_CAPACITY } from './internal/defaults'
import { TaskScheduler } from './internal/task-scheduler'
import { Wait } from './wait'

/**
 * Executor 的构造选项。
 *
 * @stability stable
 */
export type ExecutorOptions = Readonly<{ capacity?: number }>

type TaskFn<R> = (() => Promise<R>) | (() => R)

/**
 * 带并发上限与 `waitIdle` 的批量执行器。
 *
 * @stability stable
 */
export type Executor = (<R>(taskFunc: TaskFn<R>) => Promise<R>) & {
  getCapacity(): number
  setCapacity(n: number): void
  waitIdle(): Promise<void>
}

type SchedulerTaskFn = () => Promise<void>

/**
 * 创建 Executor；默认为串行执行。
 *
 * @stability stable
 */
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
