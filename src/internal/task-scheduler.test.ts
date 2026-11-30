import { TaskScheduler } from './task-scheduler'

describe('TaskScheduler', () => {
  test('按容量启动任务，FIFO 排队', () => {
    const started: number[] = []
    const releases = new Map<number, () => void>()
    const scheduler = TaskScheduler<number>(2, (task, release) => {
      started.push(task)
      releases.set(task, release)
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)
    scheduler.enqueue(3)

    expect(started).toEqual([1, 2])
    expect(scheduler.getCapacity()).toBe(2)
    expect(scheduler.active()).toBe(2)
    expect(scheduler.pending()).toBe(1)
    expect(scheduler.isFull()).toBe(true)

    releases.get(1)!()
    expect(started).toEqual([1, 2, 3])
    expect(scheduler.active()).toBe(2)
    expect(scheduler.pending()).toBe(0)

    releases.get(2)!()
    releases.get(3)!()
    expect(scheduler.active()).toBe(0)
    expect(scheduler.isFull()).toBe(false)
  })

  test('release 幂等，重复调用不会多启动任务', () => {
    const started: number[] = []
    let first_release: (() => void) | undefined
    const scheduler = TaskScheduler<number>(1, (task, release) => {
      started.push(task)
      if (task === 1) first_release = release
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)

    first_release!()
    first_release!()

    expect(started).toEqual([1, 2])
    expect(scheduler.active()).toBe(1)
    expect(scheduler.pending()).toBe(0)
  })

  test('capacity 0 只排队，扩容后开始执行', () => {
    const started: number[] = []
    const releases: Array<() => void> = []
    const scheduler = TaskScheduler<number>(0, (task, release) => {
      started.push(task)
      releases.push(release)
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)

    expect(started).toEqual([])
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(2)
    expect(scheduler.isFull()).toBe(true)

    scheduler.setCapacity(1)
    expect(started).toEqual([1])
    expect(scheduler.active()).toBe(1)
    expect(scheduler.pending()).toBe(1)

    releases[0]()
    expect(started).toEqual([1, 2])
    expect(scheduler.active()).toBe(1)
    expect(scheduler.pending()).toBe(0)

    releases[1]()
    expect(scheduler.active()).toBe(0)
  })

  test('运行中扩容与缩容', () => {
    const started: number[] = []
    const releases = new Map<number, () => void>()
    const scheduler = TaskScheduler<number>(1, (task, release) => {
      started.push(task)
      releases.set(task, release)
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)
    scheduler.enqueue(3)
    expect(started).toEqual([1])

    scheduler.setCapacity(2)
    expect(started).toEqual([1, 2])
    expect(scheduler.pending()).toBe(1)

    scheduler.setCapacity(0)
    expect(scheduler.isFull()).toBe(true)
    expect(scheduler.pending()).toBe(1)

    releases.get(1)!()
    expect(scheduler.active()).toBe(1)
    expect(scheduler.pending()).toBe(1)

    releases.get(2)!()
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(1)

    scheduler.setCapacity(1)
    expect(started).toEqual([1, 2, 3])
    expect(scheduler.active()).toBe(1)
    expect(scheduler.pending()).toBe(0)

    releases.get(3)!()
    expect(scheduler.active()).toBe(0)
  })

  test('start 内同步 enqueue / setCapacity / release 不会丢任务', () => {
    const started: number[] = []
    let scheduler!: ReturnType<typeof TaskScheduler<number>>

    scheduler = TaskScheduler<number>(1, (task, release) => {
      started.push(task)
      if (task === 1) {
        scheduler.enqueue(2)
        scheduler.setCapacity(2)
      }
      release()
    })

    scheduler.enqueue(1)

    expect(started).toEqual([1, 2])
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)
  })

  test('setCapacity 启动的任务内再次 setCapacity 不会触发 Memory 重入', () => {
    const started: number[] = []
    let scheduler!: ReturnType<typeof TaskScheduler<number>>

    scheduler = TaskScheduler<number>(0, (task, release) => {
      started.push(task)
      if (task === 1) {
        scheduler.setCapacity(2)
        scheduler.enqueue(2)
      }
      release()
    })

    scheduler.enqueue(1)
    expect(() => scheduler.setCapacity(1)).not.toThrow()

    expect(started).toEqual([1, 2])
    expect(scheduler.getCapacity()).toBe(2)
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)
  })

  test('start 内同步 release 会继续调度后续任务', () => {
    const started: number[] = []
    const scheduler = TaskScheduler<number>(1, (task, release) => {
      started.push(task)
      release()
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)
    scheduler.enqueue(3)

    expect(started).toEqual([1, 2, 3])
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)
  })

  test('start 同步抛错时释放槽位，错误交给调用方', () => {
    const error = new Error('start failed')
    const started: number[] = []
    const scheduler = TaskScheduler<number>(1, (task, release) => {
      if (task === 1) {
        throw error
      }
      started.push(task)
      release()
    })

    expect(() => scheduler.enqueue(1)).toThrow(error)
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)

    scheduler.enqueue(2)
    expect(started).toEqual([2])
    expect(scheduler.active()).toBe(0)
  })

  test('可以注入外部队列，调度顺序由队列决定', () => {
    const queue_items: number[] = []
    const started: number[] = []
    const releases = new Map<number, () => void>()
    const queue = {
      items: queue_items,
      push(task: number) {
        this.items.push(task)
      },
      size() {
        return this.items.length
      },
      take() {
        return this.items.shift()!
      },
    }
    const scheduler = TaskScheduler<number>(
      1,
      (task, release) => {
        started.push(task)
        releases.set(task, release)
      },
      queue,
    )

    scheduler.enqueue(1)
    scheduler.enqueue(2)

    expect(started).toEqual([1])
    expect(queue_items).toEqual([2])
    expect(scheduler.pending()).toBe(1)

    releases.get(1)!()
    expect(started).toEqual([1, 2])
    expect(queue_items).toEqual([])
    expect(scheduler.pending()).toBe(0)

    releases.get(2)!()
  })

  test('capacity 参数校验', () => {
    const start = () => {}

    expect(() => TaskScheduler(-1, start)).toThrow(RangeError)
    expect(() => TaskScheduler(-1.5, start)).toThrow(RangeError)
    expect(() => TaskScheduler(-Infinity, start)).toThrow(RangeError)
    expect(() => TaskScheduler(1.5, start)).toThrow(RangeError)
    expect(() => TaskScheduler(NaN, start)).toThrow(RangeError)
    expect(() => TaskScheduler('1' as any, start)).toThrow(TypeError)
    expect(() => TaskScheduler(0, start)).not.toThrow()
    expect(() => TaskScheduler(Infinity, start)).not.toThrow()

    const scheduler = TaskScheduler(1, start)
    expect(() => scheduler.setCapacity(-1)).toThrow(RangeError)
    expect(() => scheduler.setCapacity(-1.5)).toThrow(RangeError)
    expect(() => scheduler.setCapacity(1.5)).toThrow(RangeError)
    expect(() => scheduler.setCapacity(NaN)).toThrow(RangeError)
    expect(() => scheduler.setCapacity('1' as any)).toThrow(TypeError)
    expect(() => scheduler.setCapacity(Infinity)).not.toThrow()
  })

  test('Infinity 容量立即启动全部任务', () => {
    const started: number[] = []
    const scheduler = TaskScheduler<number>(Infinity, (task, release) => {
      started.push(task)
      release()
    })

    scheduler.enqueue(1)
    scheduler.enqueue(2)
    scheduler.enqueue(3)

    expect(started).toEqual([1, 2, 3])
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)
    expect(scheduler.isFull()).toBe(false)
  })

  test('大量排队任务会压缩队列头部，顺序与数量正确', () => {
    const count = 200
    const started: number[] = []
    const releases: Array<() => void> = []
    const scheduler = TaskScheduler<number>(0, (task, release) => {
      started.push(task)
      releases.push(release)
    })

    for (let i = 0; i < count; ++i) {
      scheduler.enqueue(i)
    }
    expect(scheduler.pending()).toBe(count)

    scheduler.setCapacity(1)
    for (let i = 0; i < count; ++i) {
      releases[i]()
    }

    expect(started).toHaveLength(count)
    expect(started).toEqual(Array.from({ length: count }, (_, i) => i))
    expect(scheduler.active()).toBe(0)
    expect(scheduler.pending()).toBe(0)
  })
})
