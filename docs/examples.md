# 综合示例

以下示例只展示 API 用法，省略业务函数、错误处理和完整上下文，不保证可直接运行。

## 稳定 API 示例

### 任务编排与结构化结果（Conveyor）

```ts
import { Conveyor } from 'vait'

const conveyor = Conveyor(async (id: number) => {
  const response = await fetch(`https://example.com/items/${id}`)
  return response.json()
})

conveyor.setCapacity(4)        // 最多 4 个任务同时处理
conveyor.setBacklogsLimit(20)  // waiting 任务最多 20 个

const sent_tasks = [1, 2, 3, 4].map(id => conveyor.send(id))
const results = await Promise.all(sent_tasks.map(sent => sent.getResult()))

const data = results.flatMap(result => (
  result.scene === 'done' ? [result.return_value] : []
))
```

`send` 返回 `{ handle, getResult() }`；结果场景包括 `done`、`overflow`、`processor_failure` 和 `retired/*`。

### 一次性调整 waiting 顺序（backlogsSorting）

```ts
const con = Conveyor(async (task: { id: number, priority: number }) => task.id)

con.setCapacity(0) // 先暂停，保证所有 send 都进入 waiting
const sent = [
  con.send({ id: 1, priority: 1 }),
  con.send({ id: 2, priority: 3 }),
  con.send({ id: 3, priority: 2 }),
]

con.backlogsSorting(current => (
  [...current].sort((a, b) => b.payload.priority - a.payload.priority)
))

con.setCapacity(1) // 按 priority 3 → 2 → 1 执行
const results = await Promise.all(sent.map(item => item.getResult()))
```

### 退休与 cleanup

```ts
import { cleanupConveyor, Conveyor } from 'vait'

const con = Conveyor<number, void, 'timeout'>(
  async (n, { retire_signal }) => {
    const controller = new AbortController()
    retire_signal.receive(cause => controller.abort(cause))
    await fetch(`https://example.com/items/${n}`, { signal: controller.signal })
  }
)

const sent = con.send(1)
con.retireOne(sent.handle, { cause: 'timeout' })

// 清理/暂停并退休：暂停派发并退休所有 waiting / processing
cleanupConveyor(con, 'timeout')
```

### 批量执行 async 函数（Executor）

`Executor` 是独立的轻量调度器，不基于 Conveyor；`capacity` 控制同时执行的 async 函数数量。

```ts
import { Executor, timeout } from 'vait'

const execute = Executor({ capacity: 5 })

async function fetchOne(url: string) {
  await timeout(100) // 模拟网络请求
  return 'data:' + url
}

const urls = Array.from({ length: 20 }, (_, i) => 'https://example.com/' + i)

const results = await Promise.all(
  urls.map(url => execute(() => fetchOne(url)))
)
console.log(results.length) // 20
```

需要背压、退休或状态查询时，改用 [`Conveyor`](./conveyor.md)；Executor 不提供这些生命周期能力。

### 可取消的等待与超时保护（Wait / timeout）

```ts
import { Wait, timeout, rejectTimeout } from 'vait'

// 把 Promise 的完成权交给外部回调
function waitForMessage(): Promise<string> {
  const [waiting, done, cancel] = Wait<string>()
  // socket 为外部对象占位
  socket.on('message', done)
  socket.on('close', () => cancel(new Error('socket closed')))
  return waiting
}

// 超时保护：无论哪一方先完成，都清理定时器
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  const t = timeout(ms)
  const timed = t.then(() => { throw new Error('timeout') })
  return Promise.race([promise, timed]).finally(() => rejectTimeout(t))
}

const message = await withTimeout(waitForMessage(), 3000)
```

### 带校验的状态与变更通知（Memory）

```ts
import { Memory } from 'vait'

const count = Memory(0, {
  checker: v => {
    if (!Number.isInteger(v) || v < 0) {
      throw new RangeError('count 必须是非负整数')
    }
  },
  onUpdated(new_value) {
    console.log('count changed:', new_value)
  },
})

count.update(5) // 打印 count changed: 5

try {
  count.update(1.5) // 抛 RangeError，且不会调用 onUpdated
} catch (err) {
  console.log('被拒绝:', (err as Error).message)
}

console.log(count.get()) // 5，校验失败不会写入
```

### 只需要可变引用（Reference）

```ts
import { Reference } from 'vait'

const ref = Reference(0)
ref.mutate(1) // 不做校验，也不通知
ref.get()     // 1

const [get, mutate] = Reference.tuple(0)
mutate(2)
get()         // 2
```

`Reference` 是 raw 写入原语。需要校验或变更通知时使用 [`Memory`](./memory.md)。


## Legacy 示例

以下示例使用 Legacy 模块，仅用于维护现有代码；Legacy 模块从 `vait/legacy` 导入。新代码优先使用 `Conveyor` 或 `Executor`。

### 限流并发抓取（concurrentMap）

最多 5 个请求同时进行，结果顺序与输入一致。

```ts
import { concurrentMap } from 'vait/legacy'
import { timeout } from 'vait'

async function fetchOne(url: string) {
  await timeout(100) // 模拟网络请求
  return 'data:' + url
}

const urls = Array.from({ length: 20 }, (_, i) => 'https://example.com/' + i)

const results = await concurrentMap(5, urls, (url) => fetchOne(url))
console.log(results.length) // 20
```

### 动态调整并发上限（concurrency.Valve）

```ts
import { concurrency } from 'vait/legacy'
import { timeout } from 'vait'

const valve = concurrency.Valve(2)

const running = concurrency.each(valve, [1, 2, 3, 4, 5, 6, 7, 8], async (n) => {
  await timeout(50)
  console.log('done', n)
})

setTimeout(() => valve.set(8), 100) // 运行中提高并发上限

await running
```

### 串行 + 并发组合（Sequence + concurrentMap）

用 `Sequence` 保证本地写入顺序，用 `concurrentMap` 做远端请求限流。

```ts
import { Sequence, concurrentMap } from 'vait/legacy'
import { timeout } from 'vait'

const write = Sequence()

async function download(id: number) {
  await timeout(50)
  return 'content-' + id
}

const ids = [1, 2, 3, 4, 5]

// 最多 2 个并发下载
const contents = await concurrentMap(2, ids, download)

// 逐个串行写入
for (const content of contents) {
  await write(async () => {
    await timeout(10)
    console.log('saved', content)
  })
}
```

### 带进度与错误上报的队列（Queue）

```ts
import { Queue, QueueSignal } from 'vait/legacy'
import { Signal } from 'vait'

const q = Queue(QueueSignal())
const total = 100
let done = 0

q.signal.SUCCESS.receive(() => {
  done += 1
  console.log(done + '/' + total)
})
q.signal.ERROR.receive(({ error }) => console.error('任务失败', error))

for (let i = 0; i < total; i++) {
  q.task(async () => {
    if (i === 42) throw new Error('第 42 个任务失败')
    await Promise.resolve()
  })
}

await Signal.wait(q.signal.ALL_DONE)
console.log('完成，成功', done, '个')
```

> 单个任务失败不会中断队列，失败通过 `ERROR` 信号上报。

### 同一用户串行、不同用户并行（QueuePool）

```ts
import { QueuePool } from 'vait/legacy'
import { Signal } from 'vait'

const pool = QueuePool<string, { action: string }>()

pool.signal.ERROR.receive(({ id, payload, error }) => {
  console.error('用户 ' + id + ' 的任务 ' + payload.action + ' 失败', error)
})

pool.addTask('user:1', { action: 'read' },  async () => { /* ... */ })
pool.addTask('user:1', { action: 'write' }, async () => { /* ... */ }) // 与 read 串行
pool.addTask('user:2', { action: 'read' },  async () => { /* ... */ }) // 与 user:1 并行

await Signal.wait(pool.signal.ALL_DONE)
```

### 任务排空前动态过滤（Queue + WithPayload）

```ts
import { Queue, QueueSignal, WithPayload } from 'vait/legacy'
import { Signal } from 'vait'

const q = WithPayload<number>(Queue(QueueSignal()))

q.signal.WILL_PROCESS.receive(() => {
  q.setTasks(q.getTasks().filter(t => q.getPayload(t) % 2 === 0))
})

for (let i = 0; i < 20; i++) {
  q.task(i, async () => { /* 只执行偶数 payload */ })
}

await Signal.wait(q.signal.ALL_DONE)
```
