# 反模式与误用

本页只说明**不推荐怎么写**、为什么，以及应该看哪一页。API 细节以对应模块文档为准；这里的例子故意省略业务代码。

---

## 在复杂时序中使用 await Timer.wait

**不推荐**

```ts
// 简单看是“给任务加超时”，但任务提前完成时定时器无法取消
await Promise.race([
  doWork(),
  Timer.wait(5_000),
])
```

```ts
// 多段等待中无法取消、查询或重新协调
await Timer.wait(1_000)
await doStepA()
await Timer.wait(1_000)
await doStepB()
```

**原因**

`Timer.wait(ms)` 适合**简单的一次性延时**。它只返回一个 Promise，无法取消、查询剩余时间或调整时长。

在复杂时序中，单独 `await Timer.wait(ms)` 会遇到：

- 外部取消或任务提前完成时，定时器仍然存活到超时；
- `Promise.race` 的败方无法清理；
- 多个等待之间无法共享取消、进度和重试状态；
- 需要区分“等待超时”和“业务失败”时，没有可查询的 Timer 状态。

Legacy 的 `timeout(ms)` 同样只是简单延时，更不适合复杂时序；新代码不要继续使用它。

**推荐**

简单延时可以直接使用：

```ts
await Timer.wait(1_000)
```

复杂时序使用 `Timer.timeout` 或 Timer 实例，把取消和状态显式管理起来：

```ts
const timer = Timer(Date.now, () => {
  // 超时处理
})
timer.reset(1_000)

try {
  await doWork()
} finally {
  timer.cancel() // 任务提前结束时清理
}
```

只需要回调式超时、且必须持有取消函数时：

```ts
const cancel = Timer.timeout(1_000, () => {
  // 超时处理
})

try {
  await doWork()
} finally {
  cancel()
}
```

详见 [`Timer`](./timer.md)、`Timer.wait` / `Timer.timeout` 的说明，以及 [Legacy timeout](./legacy/timeout.md)。

---

## 在 Processor 内部调用 send

**不推荐**

```ts
let con!: ConveyorInstance<number, void>

con = Conveyor(async (payload: number) => {
  con.send(2)
})
```

更危险的写法：

```ts
let con!: ConveyorInstance<number, void>

con = Conveyor(async (payload: number) => {
  const child = con.send(payload + 1)
  await child.getResult() // 默认 capacity=1：当前 processor 不结束，child 永远入不了队
})
```

**原因**

Processor 内调用 `send` 会创建新的任务。即使不 `await`，也可能造成：

- 当前任务持续产生新任务，队列无限增长或 overflow；
- 默认 capacity 为 1 时，`await child.getResult()` 会形成死锁：当前任务占用唯一槽位，子任务无法开始；
- 生命周期、retire 和错误处理不再只属于当前任务，调用方无法通过外层 `SentTask` 统一观察整条链；
- 如果 processor 在等待子任务结果，retire 当前任务也可能留下难以追踪的悬挂任务。

`send` 本身是同步的，`await con.send(...)` 只会立即得到 `SentTask`，**不会等待任务完成**。真正等待需要 `await sent.getResult()`，而在默认 capacity=1 时这会形成死锁。

**“没有 await send”并不等于安全**：它仍可能无限级联、触发 overflow，或破坏预期的任务顺序。

**推荐**

让 processor 成为叶子操作，由提交方或独立的调度层继续提交后续任务：

```ts
const con = Conveyor(async (payload: number) => {
  return work(payload)
})

const first = con.send(1)
const result = await first.getResult()
if (result.scene === 'done') {
  con.send(2)
}
```

如果确实需要在 processor 内提交子任务，应使用独立的 Conveyor / Executor 并明确其 capacity、背压和失败处理，且不要在 processor 内等待子任务完成：

```ts
const child_con = Conveyor(async (payload: number) => work(payload))
child_con.setCapacity(2)

const parent = Conveyor(async (payload: number) => {
  child_con.send(payload + 1) // 不等待，且容量独立
  return work(payload)
})
```

详见 [Conveyor](./conveyor.md) 和 [`Executor`](./executor.md)。

---

## 用 Executor 承载长期任务生命周期

**不推荐**

```ts
const execute = Executor({ capacity: 3 })

// 希望之后能查询任务状态、单个 retire、限制积压
execute(() => runJob(job))
```

**原因**

Executor 只返回普通 `Promise`，没有 `TaskHandle`、状态查询、retire、overflow 或 cleanup。

**推荐**

长期服务、同构任务、需要背压和生命周期控制时使用 [`Conveyor`](./conveyor.md)。

---

## 在任务内部等待 waitIdle

**不推荐**

```ts
const execute = Executor({ capacity: 1 })

await execute(async () => {
  await execute.waitIdle() // 等待自己结束
})
```

**原因**

当前任务本身也是 active，`waitIdle()` 会一直等待这个任务释放槽位，形成死锁。

**推荐**

在提交方等待，不要在任务内部等待自己；语义见 [`Executor.waitIdle`](./executor.md#waitidle)。

---

## 在任务或排他回调里等待 runExclusive

**不推荐**

```ts
const execute = Executor({ capacity: 1 })

execute(async () => {
  await execute.runExclusive(async () => {
    await work()
  })
})
```

**原因**

普通任务调用 `runExclusive` 时，排他段要等所有已接受的任务——包括当前任务自己——结束才开始；当前任务又在等排他段，因此会死锁。

反过来，在排他回调内部再提交任务并等待，也会死锁。新提交的任务排在当前排他段后面，要等回调结束才能启动；回调却在等它。

**推荐**

从普通任务之外协调排他段，把独占期间要做的工作直接写在回调里。回调需要子任务时，等待独立 Executor 的任务，或不要在当前回调里等待同一个 Executor 的新任务：

```ts
const execute = Executor({ capacity: 1 })

const result = await execute.runExclusive(async () => {
  return doExclusiveWork() // 直接执行，不提交给同一个 Executor
})
```

排他回调内部也不要 `await execute.waitIdle()`：回调本身正在执行，`waitIdle()` 会等待它结束。语义见 [`Executor.runExclusive`](./executor.md#runexclusive)。

---

## 忽略 executor(task) 返回的 rejection

**不推荐**

```ts
const execute = Executor({ capacity: 3 })

for (const item of items) {
  execute(async () => {
    await work(item) // 抛错时没有人处理返回的 Promise
  })
}

await execute.waitIdle()
```

**原因**

`waitIdle()` 只等待调度完成，不消费任务错误。任务返回的 Promise 被丢弃后可能产生 unhandled rejection。

**推荐**

保留任务 Promise 并统一处理：

```ts
const tasks = items.map(item => execute(async () => {
  await work(item)
}))

await execute.waitIdle()
await Promise.allSettled(tasks)
```

---

## 认为 waitIdle 会等待之后的新任务

**不推荐**

```ts
await execute.waitIdle()
execute(async () => {
  await laterWork()
})
```

**原因**

`waitIdle()` 只等待调用时已经存在、且之后进入 idle 之前的任务。调用时已经空闲会立即 resolve，之后提交的任务不属于这次等待。

**推荐**

先提交任务，再 `await waitIdle()`；如果任务会级联提交，所有级联任务都要在进入 idle 前入队。

---

## 把 cleanupConveyor 当成 destroy

**不推荐**

```ts
cleanupConveyor(con)

const sent = con.send(payload) // 误以为实例已关闭
```

**原因**

`cleanupConveyor` 只是暂停派发并退休当前任务，不关闭 Conveyor，也不会强制停止 processor。之后继续 `send` 仍会进入 waiting。

**推荐**

不再使用时丢弃实例引用。需要重新使用时显式 `setCapacity`；语义见 [cleanupConveyor](./conveyor.md#cleanupconveyor)。

---

## retire 后假设 processor 已经停止

**不推荐**

```ts
con.retireOne(sent.handle)
// 假设 processor 已经立即结束并释放了外部资源
```

**原因**

`retireOne` 只改变任务结算和 signal；processor 是否停止取决于它自己是否监听并响应 `retire_signal`。

**推荐**

在 processor 内订阅 `retire_signal`，在回调中中止 fetch、关闭连接或跳出循环；详见 [Conveyor](./conveyor.md)。

---

## 把 Signal.wait 当成历史事件队列

**不推荐**

```ts
ready.trigger()
await Signal.wait(ready) // 永远等不到
```

**原因**

`Signal.wait` 只等待**下一次**触发，不保存历史事件，也不会补触发。

**推荐**

先注册等待，再触发；或者使用保存状态的方式。详见 [`Signal.wait`](./signal.md#signalwait)。

---

## 忽略 Signal.trigger 的错误结果

**不推荐**

```ts
sig.trigger(payload)
// 监听器错误被收集到 TriggerResult，但调用方没有检查
```

**原因**

`Signal.trigger` 不抛出监听器错误，而是返回 `{ scene: 'has_error', errors }`。忽略返回值会丢失错误。

**推荐**

需要收集全部错误时检查 `TriggerResult`；需要遇到首个错误就停止时使用 `triggerWithFailfast`。详见 [`Signal`](./signal.md)。

---

## 在 onUpdated 内重入更新同一个 Memory

**不推荐**

```ts
const memory = Memory(0, {
  onUpdated(value) {
    memory.update(value + 1) // 重入
  },
})
```

**原因**

同一个 `Memory.update` 执行期间再次更新会抛 `MemoryReenteredError`，并可能让调用方误以为状态没有写入。

**推荐**

把派生更新推迟到微任务，或使用独立状态；详见 [`Memory`](./memory.md#重入)。

---

## 用 Reference 保存需要校验或通知的状态

**不推荐**

```ts
const count = Reference(0)
count.mutate(-1) // 没有校验，也没有通知
```

**原因**

`Reference` 是 raw 可变引用，不提供 checker、`onUpdated` 或重入保护。

**推荐**

需要校验、通知或重入保护时使用 [`Memory`](./memory.md)；只需要可变引用时再用 [`Reference`](./reference.md)。

---

## 把集合元素逐个包装成 Reference / Memory

**不推荐**

```ts
const refs = items.map(item => Reference(item))
```

```ts
const memories = items.map(item => Memory(item))
```

**原因**

`Reference` / `Memory` 代表的是**程序的运行状态**，不是给每个数据单元套一层容器。

把数组、列表或对象字段批量转换成 Reference / Memory 会造成：

- 每个元素都有独立实例、闭包和生命周期；
- 状态被拆散成大量小根节点，难以做整体更新和一致性检查；
- Memory 会为每个元素分别触发 `onUpdated`，产生中间状态；
- 遍历、替换、序列化时还要不断拆包；
- 元素数量增长时，实例数量和内存开销同步增长。

**推荐**

用 Reference / Memory 包住整个数组或对象：

```ts
const items_ref = Reference(items)

items_ref.mutate([
  ...items_ref.get(),
  next_item,
])
```

```ts
const items_memory = Memory(items)

items_memory.update([
  ...items_memory.get(),
  next_item,
])
```

需要更新数组元素时，保持不可变更新：

```ts
items_ref.mutate(
  items_ref.get().map(item => (
    item.id === target_id ? { ...item, value: next_value } : item
  )),
)
```

数组是一个状态根；除非某个元素确实需要独立的生命周期和观察边界，否则不要为每个元素创建实例。对象字段也遵循同样原则：优先包住整体，而不是制造大量碎片化状态。

详见 [`Reference`](./reference.md) 和 [`Memory`](./memory.md)。

---

## 直接修改 ref.get() / memory.get() 返回的对象

**不推荐**

```ts
const ref = Reference({ a: 9 })
const obj = ref.get()
obj.a = 10
```

```ts
const memory = Memory({ a: 9 })
const obj = memory.get()
obj.a = 10 // 绕过了 checker 和 onUpdated
```

**原因**

`Reference` / `Memory` 只负责持有值；直接修改 `get()` 返回的对象不会经过 `mutate` / `update`：

- 不会触发 `Memory` 的 checker 和通知；
- 不会形成一次明确的状态更新；
- 其他持有同一对象引用的代码会看到未受控的修改；
- 破坏了“每次更新都通过 API”的一致性。

**推荐**

保持不可变更新，通过 `mutate` / `update` 替换为新对象：

```ts
const ref = Reference({ a: 9 })

ref.mutate({
  ...ref.get(),
  a: 10,
})
```

```ts
const memory = Memory({ a: 9 })

memory.update({
  ...memory.get(),
  a: 10,
})
```

数组也使用新数组：

```ts
ref.mutate([...ref.get(), next])
```

详见 [`Reference`](./reference.md) 和 [`Memory`](./memory.md)。

---

## Timer 创建后忘记 reset，或 fired 后继续 reset

**不推荐**

```ts
const timer = Timer(Date.now, () => {})
// 永远不会触发

timer.reset(100)
// onTimeout 后
timer.reset(100) // 抛错
```

**原因**

Timer 创建后是 `idle`；必须 `reset(ms)` 才开始计时。`fired` 是终态，不能再次 `reset`。

**推荐**

明确 `reset` / `cancel` 的生命周期；需要再次计时时创建新的 Timer。详见 [`Timer`](./timer.md)。

---

## 在新项目中使用 Legacy API

**不推荐**

在新项目中选择 `Queue`、`QueuePool`、`Sequence`、`Concurrent`、`concurrency`、`concurrentMap`、`Memo` 等 Legacy API 作为基础抽象。

**原因**

Legacy API 只为已有代码保留，不再主动增加能力，也不会围绕新设计演进。它们中一些模块本身存在瑕疵、缺陷，其中的设计也并非尽善。

**推荐**

新项目应使用当前的 Stable API：

| Legacy | 推荐替代 |
| --- | --- |
| `Queue` / `QueuePool` | [`Conveyor`](./conveyor.md) |
| `Sequence` / `Concurrent` | [`Executor`](./executor.md) 或 [`Conveyor`](./conveyor.md) |
| `concurrency` / `concurrentMap` | [`Executor`](./executor.md) 或 [`Conveyor`](./conveyor.md) |
| `Memo` / `WithValidating` / `ChangedSignal` | [`Memory`](./memory.md) / [`Reference`](./reference.md) / [`Signal`](./signal.md) |

只有在维护已有 Legacy 代码时才从 `vait/legacy` 导入；不要在新代码中为了“兼容”而继续扩展 Legacy 用法。详见 [Legacy 文档](./README.md#legacy) 和 [从 v4 迁移到 v5](./migration-from-v4.md)。

---

## backlogsSorting 中执行写操作或期待自动重排

**不推荐**

```ts
con.backlogsSorting(current => {
  con.send(extra) // 排序期间写操作会被拒绝
  return current
})
```

**原因**

`backlogsSorting` 只对当前 waiting 队列做一次性排序；排序期间 Conveyor 的写方法会抛错，后续 `send` 也不会自动应用这次排序。

**推荐**

先暂停并发送完任务，再排序；需要后续任务也有序时，在提交前自行控制顺序。详见 [backlogsSorting](./conveyor.md#backlogssorting)。
