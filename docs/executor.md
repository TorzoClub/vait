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
  runExclusive<R>(fn: TaskFn<R>): Promise<R>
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

`waitIdle()` 等待当前 Executor 真正进入空闲：active 与 pending 归零，并且没有等待或执行中的 `runExclusive`，也没有被排他段挡住的任务。

- 已入队但还没开始的任务也会等待；
- `runExclusive` 的等待、回调本身以及排在它后面的任务也会等待；
- 任务失败不会让 `waitIdle()` reject，失败仍然通过各自返回的 Promise 处理；
- 空闲时调用会立即 resolve；
- 多个等待者可以同时等待；
- 当前空闲后再提交的任务，不属于已经开始的 `waitIdle()` 等待范围。

不要在正在执行的任务或 `runExclusive` 回调内部 `await executor.waitIdle()`：它们自己还在执行，`waitIdle()` 会等待自己结束，形成死锁。

### runExclusive

`runExclusive(fn)` 创建一个一次性的排他段：等调用前已经接受的任务全部结束，再执行回调；调用后提交的任务要等回调结束才能启动。

```ts
const execute = Executor({ capacity: 3 })

const first = execute(async () => {
  // A
})

const result = await execute.runExclusive(async () => {
  // A 已经结束，这里不会与任何普通任务重叠
  return 'snapshot'
})
```

- **边界在调用时同步确定。** 调用前已经接受的普通任务，包括正在执行和仍在排队的任务，都会继续运行直到结算；全部结算后才调用 `fn`。调用之后提交的任务会进入下一段，即使有空闲槽位、即使之后提高 capacity 也不会提前启动。必须在调用 `runExclusive` 时直接建立边界，不能先 `await` 其他操作再调用。
- **回调总是异步启动。** 即使没有前序任务，`fn` 也通过微任务调用，不在 `runExclusive` 的调用栈中同步执行。`fn` 不接收参数，可以同步返回或返回 Promise。
- **`fn` 不是普通任务。** 它不经过并发队列，不占 capacity 槽位，没有 TaskHandle。返回的 Promise 直接采用 `fn` 的返回值；同步抛错和 rejected Promise 都会以原始错误 reject。
- **失败不改变闸门。** 前序普通任务失败仍然算结算，不阻挡 `runExclusive`；`fn` 抛错或 reject 后，已经排在后面的任务仍会正常执行。`runExclusive` 不提供回滚，回调执行到一半失败时，之前发生的修改不会撤销。
- **多次调用按顺序串行。** 第二个 `runExclusive` 要等第一个完成；两次调用之间提交的普通任务位于第一个排他段之后、第二个排他段之前。回调里不等待地再次调用 `runExclusive` 也只会继续排在队尾，不会插队；在回调里等待它仍会死锁，见下文。
- **它与 capacity 相互独立。** 闸门不会修改 capacity，也不会临时提高或恢复它。如果 capacity 为 0 且前序还有等待任务，`runExclusive` 只能等 capacity 恢复；如果前序已经清空，回调本身不占槽位，capacity 为 0 时仍可执行。回调期间修改 capacity 会保留到之后生效。
- **返回 Promise 结算时闸门已经打开。** 实现会先推进到后面的任务，再结算 `runExclusive` 的返回 Promise，所以 `await runExclusive()` 恢复时，后面的普通任务可能已经启动。所有必须独占执行的工作都要放进 `fn`；`await` 之后的代码不属于排他段。
- **等待集合在调用时固定。** 它等的是调用时已经接受的整组任务，不只是正在执行的任务；新提交的任务不会扩大等待集合，因此持续提交不会让已经调用的 `runExclusive` 一直等不到执行。

排他段只针对同一个 Executor 接受的普通任务。它不会暂停其他 Executor，也不包含调用方在普通任务结果 Promise 上附加的后续处理。调用一旦发生就已经排队：外部用超时放弃等待不会取消它，回调之后仍可能执行；如果前序任务或回调永远不 settle，后续工作也会一直等待。

不要在普通任务里调用并 `await` 同一个 Executor 的 `runExclusive`，也不要在回调里 `await` 同一个 Executor 提交的任务，两者都会形成死锁。详见[反模式与误用](./anti-patterns.md)。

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
- `runExclusive` 把调用前的任务封成前序段，让后续任务在回调结束前保持不可派发；`fn` 本身不占并发槽位；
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
| 一次性的排他段 | `runExclusive()` | 暂不支持 |
| 内置 timeout | 不支持 | 不支持，需自行组合 |

选择建议：

- 一次性批处理、每次任务逻辑不同：`Executor`；
- 长期服务、同构任务、需要生命周期和审计：`Conveyor`。
