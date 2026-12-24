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
 * 带并发上限、`runExclusive` 与 `waitIdle` 的批量执行器。
 *
 * @stability stable
 */
export type Executor = (<R>(taskFunc: TaskFn<R>) => Promise<R>) & {
  getCapacity(): number
  setCapacity(n: number): void
  waitIdle(): Promise<void>
  runExclusive<R>(fn: TaskFn<R>): Promise<R>
}

type SchedulerTaskFn = () => Promise<void>

type ExclusiveEntry = Readonly<{
  run: () => unknown
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}>

type Segment = {
  tasks: SchedulerTaskFn[]
  exclusive?: ExclusiveEntry
}

/**
 * 创建 Executor；默认为串行执行。
 *
 * @stability stable
 */
export function Executor(options: ExecutorOptions = {}): Executor {
  const idle_waiters = new Set<() => void>()
  // 按排他调用切段：只有最后一个段没有 exclusive，是接受新任务的开放段；
  // 只有队首段的普通任务可以进入 scheduler。
  const segments: Segment[] = [{ tasks: [] }]

  let exclusive_running: ExclusiveEntry | undefined
  let is_flushing = false
  let is_advancing = false
  let needs_advance = false

  const scheduler = TaskScheduler<SchedulerTaskFn>(
    options.capacity ?? D_EXECUTOR_CAPACITY,
    (taskFn, release) => {
      const finish = () => {
        release()
        advance()
      }

      taskFn().then(finish, finish)
    }
  )

  function isIdle(): boolean {
    if (exclusive_running !== undefined) {
      return false
    } else if (segments.length !== 1) {
      return false
    } else {
      const head = segments[0]
      return (head.exclusive === undefined)
        && (head.tasks.length === 0)
        && (scheduler.active() === 0)
        && (scheduler.pending() === 0)
    }
  }

  function notifyIdleIfNeeded(): void {
    if (isIdle()) {
      const current_idle_waiters = [...idle_waiters]
      idle_waiters.clear()
      current_idle_waiters.forEach(done => done())
    }
  }

  // 只把队首段的任务交给 scheduler。执行中的任务同步提交的新任务会落在这里，
  // 由外层循环继续按 FIFO 交接，不能让更晚提交的任务越过已有的 pending 任务。
  function flushHeadTasks(): void {
    if (is_flushing) {
      return
    } else {
      is_flushing = true
      try {
        const tasks = segments[0].tasks
        let index = 0

        while (index < tasks.length) {
          scheduler.enqueue(tasks[index])
          index += 1
        }
        // 执行时同步追加到同一段的任务也已包含在 index 内。循环结束后一次性
        // 移除已交接的前缀，避免大量待执行任务逐项 shift 的 O(n²) 开销。
        tasks.splice(0, index)
      } finally {
        is_flushing = false
      }
    }
  }

  function startExclusive(entry: ExclusiveEntry): void {
    Promise.resolve()
      .then(() => entry.run())
      .then(
        value => finishExclusive(entry, true, value),
        error => finishExclusive(entry, false, error),
      )
  }

  function finishExclusive(
    entry: ExclusiveEntry,
    success: boolean,
    value: unknown,
  ): void {
    if (exclusive_running !== entry) {
      return
    } else {
      exclusive_running = undefined
      if (segments[0].exclusive === entry) {
        segments.shift()
      }

      // 先推进闸门，再向调用方结算，保证 Promise settle 时后续段已经可以派发。
      advance()

      if (success) {
        entry.resolve(value)
      } else {
        entry.reject(value)
      }
    }
  }

  function advance(): void {
    if (is_advancing) {
      needs_advance = true
    } else {
      is_advancing = true
      try {
        do {
          needs_advance = false

          if (exclusive_running === undefined) {
            flushHeadTasks()

            const head = segments[0]
            const head_drained = (head.tasks.length === 0)
              && (scheduler.active() === 0)
              && (scheduler.pending() === 0)

            if (head_drained && head.exclusive !== undefined) {
              exclusive_running = head.exclusive
              startExclusive(head.exclusive)
            }
          }
        } while (needs_advance && (exclusive_running === undefined))
      } finally {
        is_advancing = false
      }

      notifyIdleIfNeeded()
    }
  }

  function exec<R>(taskFunc: TaskFn<R>): Promise<R> {
    return new Promise((resolve, reject) => {
      const taskFn: SchedulerTaskFn = async () => {
        try { resolve(await taskFunc()) }
        catch (error) { reject(error) }
      }
      const tail = segments[segments.length - 1]

      tail.tasks.push(taskFn)
      if (tail === segments[0]) {
        flushHeadTasks()
      }
    })
  }

  function runExclusive<R>(fn: TaskFn<R>): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      const tail = segments[segments.length - 1]

      tail.exclusive = {
        run: fn,
        resolve: value => resolve(value as R),
        reject,
      }
      segments.push({ tasks: [] })
      advance()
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
    runExclusive,
  })
}
