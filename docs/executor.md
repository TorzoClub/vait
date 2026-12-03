# 批量执行：Executor（Stable）

```ts
import { Executor } from 'vait'
```

`Executor` 是一个轻量的并发批处理工具：

- 每次调用 `executor(taskFunc)` 提交一个同步或异步任务；
- 任务按 FIFO 排队；
- 同时执行数量不超过 `capacity`；
- 返回普通 `Promise<R>`。

它**不是**一个长期任务编排器：没有 TaskHandle、状态查询、retire、timeout 或 destroy。需要这些能力时使用 [`Conveyor`](./conveyor.md)。

---

## 快速开始

```ts
const execute = Executor({ capacity: 3 })

const results = await Promise.all([
  execute(async () => 1),
  execute(async () => 2),
  execute(async () => 3),
  execute(async () => 4),
  execute(async () => 5),
])

console.log(results) // [1, 2, 3, 4, 5]
```

结果顺序由调用方自己的 Promise 顺序决定；Executor 只负责调度，不改变返回值。

---

## API

```ts
type ExecutorOptions = Readonly<{
  capacity?: number
}>

type TaskFn<R> = (() => Promise<R>) | (() => R)

type Executor = (<R>(taskFunc: TaskFn<R>) => Promise<R>) & {
  getCapacity(): number
  setCapacity(n: number): void
  waitIdle(): Promise<void>
}

function Executor(options?: ExecutorOptions): Executor
```

### Executor(options?)

| option | 默认值 | 说明 |
| --- | --- | --- |
| `capacity` | `1` | 同时执行的任务上限；支持 `0` 和 `Infinity` |

`capacity` 接受**非负整数或 `Infinity`**：

- 负数（所有小于 0 的数，包括负小数和 `-Infinity`）抛 `RangeError`；
- 非整数（如 `1.5`）、`NaN` 抛 `RangeError`；
- 非 `number` 值（如字符串）抛 `TypeError`；
- `0` 表示只排队，不执行；
- `Infinity` 表示不限制并发。

### executor(taskFunc)

提交一个异步函数，返回它的结果 Promise：

```ts
const value = await execute(async () => {
  return 42
})
```

- `taskFunc` 的返回值类型会被保留；
- `taskFunc` 抛错或返回 rejected Promise 时，结果 Promise 以原始错误 reject；
- 一个任务失败不会影响队列中的后续任务；
- 任务可以同步抛错，也会被转换成 rejection。

### getCapacity

```ts
execute.getCapacity() // 当前容量
```

返回当前并发上限，包含构造时传入的 `capacity` 和后续 `setCapacity` 的结果。

### setCapacity

```ts
execute.setCapacity(5)
```

- 提高 capacity 会立即补位；
- 降低 capacity 不会打断已经运行的任务，只会限制后续派发；
- `capacity` 为 `0` 时任务继续排队，直到再次提高。

### waitIdle

```ts
const ex = Executor({ capacity: 3 })

for (const item of arr) {
  ex(async () => {
    await work(item)
  })
}

await ex.waitIdle()
console.log('all done')
```

`waitIdle()` 等待当前 Executor 的 active 与 pending 都归零：

- 已入队但还没开始的任务也会等待；
- 任务失败不会让 `waitIdle()` reject，失败仍然通过各自返回的 Promise 处理；
- 空闲时调用会立即 resolve；
- 多个等待者可以同时等待；
- 当前空闲后再提交的任务，不属于已经开始的 `waitIdle()` 等待范围。

不要在正在执行的任务内部 `await executor.waitIdle()`：该任务本身也是 active，会等待自己结束，形成死锁。

---

## 调度语义

```text
executor(fn)
   │
   ▼
FIFO 队列
   │
   ▼
有空闲槽位？
   ├─ 是 ──► 调用 fn，完成后 release 槽位
   └─ 否 ──► 继续排队
```

- 默认串行；
- 任务开始时按调用顺序从队头取；
- 每个任务完成后立即尝试启动后续任务；
- Executor 不保存任务队列的可观测句柄，也不提供取消接口。

---

## 错误语义

```ts
const error = new Error('boom')

await execute(async () => {
  throw error
})
```

失败特点：

- reject 原因就是原始错误对象；
- 不包装成 `ConveyorError`；
- 不改变 Executor 或后续任务的可用性；
- 没有结果 scene，也没有 overflow 结果。

---

## 与 Conveyor 的分工

| 能力 | Executor | Conveyor |
| --- | --- | --- |
| 每次提交不同逻辑 | 支持 | 需要预先定义 processor |
| 普通 Promise 结果 | 支持 | `SentTask.getResult()` |
| 并发容量 | 支持 | 支持 |
| FIFO 排队 | 支持 | 支持 |
| 等待全部完成 | `waitIdle()` | 逐个 `getResultByHandle` / 结果 Promise |
| 积压上限 / overflow | 不支持 | 支持 |
| TaskHandle / 状态查询 | 不支持 | 支持 |
| retire / retire_signal | 不支持 | 支持 |
| backlogsSorting | 不支持 | 支持 |
| cleanup | 不支持 | 支持 |
| 内置 timeout | 不支持 | 不支持，需自行组合 |

选择建议：

- 一次性批处理、每次任务逻辑不同：`Executor`；
- 长期服务、同构任务、需要生命周期和审计：`Conveyor`。
