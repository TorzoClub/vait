import { Memory } from "../memory"
import { Reference } from "../ref"

export type TaskQueue<T> = Readonly<{
  push(task: T): void
  size(): number
  take(): T
}>

export type TaskScheduler<T> = Readonly<{
  enqueue(task: T): void
  setCapacity(n: number): void
  getCapacity(): number
  pending(): number
  active(): number
  isFull(): boolean
}>

function checkCapacity(n: number): void {
  if (n < 0) {
    throw new RangeError('capacity should >= 0')
  } else if (n !== Infinity && !Number.isInteger(n)) {
    throw new TypeError('capacity should be integer or Infinity')
  }
}

function FIFOQueue<T>(): TaskQueue<T> {
  const queue: T[] = []
  let queue_head = 0

  return {
    push(task) {
      queue.push(task)
    },
    size: () => queue.length - queue_head,
    take() {
      const task = queue[queue_head]
      queue_head += 1

      if (queue_head === queue.length) {
        queue.length = 0
        queue_head = 0
      } else if (queue_head >= 64 && queue_head * 2 >= queue.length) {
        // 避免长期运行时已消费元素一直留在数组头部。
        queue.splice(0, queue_head)
        queue_head = 0
      }

      return task
    },
  }
}

/**
 * 最小调度器：只负责队列、并发容量和 pump。
 *
 * start 在取得槽位后被同步调用，调用方必须在任务结束时调用一次 release；
 * release 是幂等的。调度器不保存任务结果，也不处理任务错误——这些属于
 * 调用方的策略。
 *
 * queue 默认是内部 FIFO；Conveyor 这类需要自己排序/移除待处理项的使用方
 * 可以注入自己的队列。
 */
export function TaskScheduler<T>(
  init_capacity: number,
  start: (task: T, release: () => void) => void,
  queue: TaskQueue<T> = FIFOQueue<T>(),
): TaskScheduler<T> {
  const capacity = Memory(init_capacity, { checker: checkCapacity })

  const [ activeCount, setActiveCount ] = Reference.tuple(0)
  const [ isPumping, setPumping ] = Reference.tuple(false)
  const [ needPumping, setNeedPumping ] = Reference.tuple(false)

  const isFull = () => activeCount() >= capacity.get()

  const pending = () => queue.size()

  function pump(): void {
    if (isPumping()) {
      setNeedPumping(true)
    } else {
      startPumping()
    }
  }

  function startPumping() {
    setPumping(true)
    try {
      do {
        setNeedPumping(false)

        while (!isFull() && (pending() > 0)) {
          const task = queue.take()
          setActiveCount(activeCount() + 1)

          let released = false
          const release = () => {
            if (!released) {
              released = true
              setActiveCount(activeCount() - 1)
              pump()
            }
          }

          try {
            start(task, release)
          } catch (error) {
            // start 同步抛错时释放刚刚取得的槽位，再把错误交给调用方。
            release()
            throw error
          }
        }
      } while (needPumping())
    } finally {
      setPumping(false)
    }
  }

  return Object.freeze({
    enqueue(task: T) {
      queue.push(task)
      pump()
    },

    setCapacity(n: number) {
      capacity.update(n)
      pump()
    },
    getCapacity: capacity.get,

    pending,
    active: activeCount,
    isFull,
  })
}
