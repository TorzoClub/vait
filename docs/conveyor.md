# 任务编排：Conveyor（Stable）

```ts
import {
  Conveyor,
  ConveyorError,
} from 'vait'
```

`Conveyor` 是一个长期存活的任务编排器：

- 构造时定义一次 `processor`；
- 通过 `send(payload)` 提交同构任务；
- 每个任务有独立 `TaskHandle`、状态和 `retire_signal`；
- 支持并发上限、积压上限、主动退休和一次性队列排序。

默认 capacity 为 **1**，即串行执行。

---

## 快速开始

```ts
const con = Conveyor(async (n: number) => {
  await new Promise(resolve => setTimeout(resolve, 100))
  return n * 2
})

con.setCapacity(3)

const sent = con.send(21)
const result = await sent.getResult()

if (result.scene === 'done') {
  console.log(result.return_value) // 42
}
```

`send` 返回 `SentTask`，不是直接返回 Promise：

```ts
type SentTask<Result> = Readonly<{
  handle: TaskHandle
  getResult(): Promise<Result>
}>
```

`getResult()` 是幂等的，同一个 `SentTask` 每次返回同一个 Promise。

### 任务描述

`Conveyor` 支持两种构造方式。只传 processor 时，任务描述固定为 `N/A`：

```ts
const con = Conveyor(async (n: number) => n)
String(con.send(1).handle) // ConveyorTask(desc=[[N/A]])
```

也可以在 processor 前传入 `desc` 函数，用 payload 生成任务描述：

```ts
const con = Conveyor(
  (payload: string) => payload,
  async (payload: string) => payload,
)
String(con.send('abc').handle) // ConveyorTask(desc=[[abc]])
```

`desc` 的返回值会原样放进 `[[...]]`；例如返回 `` `task ${payload}` `` 时，字符串是 `ConveyorTask(desc=[[task abc]])`。

`TaskHandle` 是对象而不再是 Symbol，因此可以作为旧环境的 `WeakMap` key。字符串表示用于调试；不要对它做 JSON 序列化：

```ts
JSON.stringify(sent.handle) // 抛 ConveyorError('TaskHandle cannot be serialized')
```

`TaskHandle` 是对象，不能用 `Symbol` 或其他自定义值伪造；查询和退休时应始终使用 `SentTask.handle`、`Task.handle` 或 processor 的 `options.handle`。

---

## 配置

| 配置 | 默认值 | 设置方法 | 说明 |
| --- | --- | --- | --- |
| capacity | `1` | `setCapacity(n)` | 同时执行的任务上限；`0` 表示暂停派发；`Infinity` 表示不限制 |
| backlogs_limit | `Infinity` | `setBacklogsLimit(n)` | waiting 任务数量上限；达到上限后新的 `send` 返回 overflow |

### setCapacity

接受**非负整数或 `Infinity`**：

- 负数（所有小于 0 的数，包括负小数和 `-Infinity`）抛 `RangeError`；
- 非整数（如 `1.5`）、`NaN` 抛 `RangeError`；
- 非 `number` 值（如字符串）抛 `TypeError`；
- `Infinity` 表示不限制并发；
- `0` 只暂停新的派发，不打断已经 processing 的任务。

### setBacklogsLimit

接受**非负整数或 `Infinity`**，校验规则同上。

- 只统计 `waiting` 任务，不包含正在 `processing` 的任务；
- 检查发生在入队之前：当前 waiting 数 `>= limit` 时，`send` 返回 overflow；
- `setBacklogsLimit(0)` 会让所有新的 `send` 都 overflow；
- 降低 limit 不会驱逐已经排队的任务。

---

## 调用流程

```text
send(payload)
   │
   ├─ waiting 数 >= backlogs_limit ──► overflow SentTask
   │
   ▼
创建 InternalTask（waiting）
   │
   ▼
进入 backlogs，等待 capacity 槽位
   │
   ▼
processing ──► processor(payload, { handle, retire_signal })
   │
   ├─ resolve ──► done
   ├─ reject / throw ──► failure
   ├─ retireOne ──► retired/in_processing
   └─ retireOne（waiting）──► retired/in_waiting
```

processor 在 `send` 返回前就可能被同步调用；这一点与 Queue 的“不会立即执行”不同。

---

## 任务状态

`getTaskStatus(handle)` 返回以下状态：

| 状态 | 含义 |
| --- | --- |
| `waiting` | 在 backlogs 中等待槽位 |
| `processing` | processor 正在执行 |
| `done` | processor 正常返回 |
| `failure` | processor 抛错或 Promise reject |
| `retired/in_waiting` | 排队中被 `retireOne` / `retireOneIgnoreProcessing` 退休 |
| `retired/in_processing` | 执行中被 `retireOne` 退休 |

所有状态都是终态集合：

```text
done
failure
retired/in_waiting
retired/in_processing
```

进入终态后不会被晚到的 processor settle 改写。

---

## send 结果

`getResult()` 的结果是判别联合：

| scene | 字段 | 说明 |
| --- | --- | --- |
| `done` | `return_value` | processor 正常返回 |
| `processor_failure` | `error` | processor 抛错 / reject |
| `retired/in_waiting` | `cause` | 排队中被退休 |
| `retired/in_processing` | `cause` | 执行中被退休 |
| `overflow` | 无 | 积压已达到上限，任务未创建 |

要点：

- **processor 失败不会让 `getResult()` reject**，而是返回 `processor_failure`；
- overflow 的 `SentTask.handle` 不会注册到任务池；对它调用 `getTaskStatus` 会抛 `ConveyorError`；
- overflow 的 `getResult()` 是已经 resolve 的 Promise；
- `send` 本身同步抛出的错误只来自参数/排序 guard 等同步校验，不会来自 processor。

---

## Retire

### retireOne(handle, { cause? })

按 TaskHandle 退休任务：

| 任务位置 | 返回值 | 结果 |
| --- | --- | --- |
| waiting | `{ scene: 'retired' }` | 从 backlogs 删除，结果 `retired/in_waiting` |
| processing | `{ scene: 'in_processing' }` | 立即释放槽位，结果 `retired/in_processing` |
| 已终态 / 不存在 | `{ scene: 'not_found' }` | 无变化 |

processing 任务被退休后：

- 槽位立即释放，后面的 waiting 任务可以开始；
- processor 不会强制停止，后续 resolve/reject 会被忽略；
- `retire_signal` 会被触发。

### retireOneIgnoreProcessing(handle, { cause? })

只退休 waiting 任务；processing 任务返回 `{ scene: 'not_found' }`，不会被中断。

### RetireCause

```ts
type RetireCauseOf<C extends string> = C | 'default'
```

- 默认 cause 是 `'default'`；
- 可以通过 `Conveyor<Payload, Return, 'timeout' | 'outside'>` 自定义允许的 cause；
- `retireOne(handle, { cause: 'timeout' })` 的结果会携带 `cause: 'timeout'`。

### retire_signal

processor 的第二个参数提供：

```ts
type ProcessorOptions<Payload, C extends string> = Readonly<{
  handle: TaskHandle
  retire_signal: RetireSignal<RetireCauseOf<C>>
  retireThis: RetireThis<C>
  getResultByHandle(
    handle: TaskHandle,
  ): Promise<ConveyorSendResult<unknown, C>>
}>

type RetireThis<C extends string> = (
  opts?: { cause?: RetireCauseOf<C> } | RetireCauseOf<C>,
) => RetireResult

type RetireSignal<C extends string> = Signal<C> & Readonly<{
  getCause(): C | undefined
}>
```

- `retireThis(opts?)` 可以直接退休当前任务，等价于 `retireOne(handle, opts)`；与 `retire_signal` 配合可用于“收到中断后主动清理并结算”；
- 只有 processing 任务被退休时触发；
- waiting 任务被退休时 processor 不会启动，因此没有 signal；
- `getCause()` 保留本次 retire 的 cause；
- processor 如果在 `await` 之后才订阅，仍然可以通过 `getCause()` 读到已经发生的 cause；
- handler 抛错会由 `console.warn` 输出，不阻止任务结算。

---

## cleanupConveyor

`cleanupConveyor` 是 `destroy` 的组合替代：暂停 Conveyor，并退休所有 waiting / processing 任务。它不会强制停止 processor，也不会关闭 Conveyor 实例。

完整说明见 [超时与清理：conveyor-helpers](./conveyor-helpers.md#cleanupconveyor)。

---

## backlogsSorting

`backlogsSorting(sorter)` 是一次性的 waiting 队列排序：

```ts
type BacklogsSorter<Payload> = (
  current: readonly Task<Payload>[]
) => readonly Task<Payload>[]
```

规则：

- sorter 收到当前 waiting 的只读 `Task` 视图；
- 必须返回当前任务的**完整排列**：长度、ID 集合都必须一致；
- sorter 返回的 Task 字段不会被采用，只使用 ID 顺序；
- 非法排列、foreign ID、重复 ID 或不存在的 ID 会同步抛 `ConveyorError`，backlogs 不变；
- sorter 自身抛出的错误会原样传播，backlogs 不变；
- 空 backlogs 不会调用 sorter；
- 排序不会自动启动任务，也不会改变正在 processing 的任务；
- 排序后新的 `send` 仍然追加到尾部；排序是快照，不是持续策略。

### 优先级工作流

```ts
con.setCapacity(0)       // 先暂停
const a = con.send('a')
const b = con.send('b')
const c = con.send('c')

con.backlogsSorting(current => [
  current[2], // c
  current[0], // a
  current[1], // b
])

con.setCapacity(1)       // 按 c → a → b 执行
```

### 排序期间的限制

sorter 执行期间：

- 允许：`getBacklogs()`、`getProcessing()`、`getTaskStatus()`、`getResultByHandle()`、`getState()`；
- 禁止：`send`、`setCapacity`、`setBacklogsLimit`、`retireOne`、`retireOneIgnoreProcessing`、嵌套 `backlogsSorting`。

禁止的写方法会同步抛 `ConveyorError`，不会修改状态。

---

## 查询

### getState

| 状态 | 条件 |
| --- | --- |
| `idle` | capacity > 0，无 processing |
| `paused` | capacity = 0，无 processing |
| `working/controlled` | 有 processing，且 waiting 数 < backlogs_limit |
| `working/swamped` | 有 processing，且 waiting 数 >= backlogs_limit |
| `working/in_paused` | capacity = 0，仍有 processing |

### getBacklogs / getProcessing

- `getBacklogs()` 返回当前 waiting 顺序的 `Task[]`；
- `getProcessing()` 返回当前 processing 的 `Task[]`；
- 两者都返回新数组，修改返回数组不会影响内部状态；
- `Task` 视图是冻结的快照，status 不会随内部状态变化而更新，需要重新查询。

### getTaskStatus

未知 handle 抛 `ConveyorError`；overflow 的 handle 也属于未知 handle。

### getResultByHandle

```ts
const result = await con.getResultByHandle(handle)
```

- 与对应 `SentTask.getResult()` 返回同一个 Promise；
- 适用于已经持有 handle、不方便保留 `SentTask` 的场景；
- 未知 handle 与 overflow handle 会同步抛 `ConveyorError`；
- 结果 Promise 在任务结算前 pending，结算后 resolve；
- 只读，可在 `backlogsSorting` 期间调用。

processor 的 `options.getResultByHandle(handle)` 也能读取当前任务结果；它的返回类型为 `unknown`，因为 `ProcessorReturn` 由 processor 返回值推断，避免反向类型循环。需要具体结果类型时，使用上层 `Conveyor` 的 `getResultByHandle`。

---

## 错误与边界

- `ConveyorError` 用于：`getTaskStatus` / `getResultByHandle` 的未知 handle、排序合法性错误、排序期间写操作 guard。
- `ConveyorError` 不用于 processor 失败；processor 失败走 `processor_failure` 结果。
- `retire_signal` handler 错误只 warn，不影响结算。
- 终态任务再次 retire 返回 `not_found`。
- 所有公开方法返回的实例/`SentTask`/`Task` 视图均为只读快照；Conveyor 实例和 `SentTask` 本身被冻结。

### 与 timeout / cleanup 的关系

Conveyor 本身不内置 waiting/processing timeout，也没有 `destroy` / `destroyed` 状态。超时和批量清理使用单独的 [conveyor-helpers](./conveyor-helpers.md)：

- `ProcessorWithTimer`：从 processor 开始执行时计时；
- `sendWithTimer`：从 send 时开始计时，覆盖 waiting 和 processing；
- `cleanupConveyor`：暂停并退休 waiting / processing 任务。

超时最终表现为带用户自定义 cause 的 `retired/...` 结果，不是独立的 `timeout` scene。

---

## 类型

```ts
Conveyor<Payload, ProcessorReturn, C extends string = never>(
  desc: (payload: Payload) => string,
  processor: (payload: Payload, options: ProcessorOptions<Payload, C>) => Promise<ProcessorReturn>
): ConveyorInstance<Payload, ProcessorReturn, C>

Conveyor<Payload, ProcessorReturn, C extends string = never>(
  processor: (payload: Payload, options: ProcessorOptions<Payload, C>) => Promise<ProcessorReturn>
): ConveyorInstance<Payload, ProcessorReturn, C>

type TaskHandle = Readonly<{
  toString(): string
  toJSON(): never
}>
```

常用导出：

- `Conveyor`
- `ConveyorInstance`
- `ConveyorError`
- `ConveyorSendResult`
- `TaskHandle`
- `Task`
- `SentTask`
- `TaskStatus`
- `RetireResult`
- `RetireCauseOf`
- `RetireSignal`
- `Processor`
- `ProcessorOptions`
- `BacklogsSorter`
- `RetireThis`
- `RetireThisOptions`

---

## 示例

### 限流与背压

```ts
const con = Conveyor(async (url: string) => {
  const response = await fetch(url)
  return response.text()
})

con.setCapacity(3)
con.setBacklogsLimit(20)

const sent_tasks = urls.map(url => con.send(url))
for (const sent of sent_tasks) {
  const result = await sent.getResult()
  if (result.scene === 'done') console.log(result.return_value)
}
```

### 退休并触发 processor 收尾

```ts
const con = Conveyor<number, void, 'outside'>(async (n, { retire_signal }) => {
  const controller = new AbortController()

  retire_signal.receive(cause => {
    controller.abort(cause)
  })

  await fetch(`/work/${n}`, { signal: controller.signal })
})

const sent = con.send(1)
con.retireOne(sent.handle, { cause: 'outside' })
```

### cleanup 后继续使用同一实例

```ts
cleanupConveyor(con, 'default')

// 仍可继续发送；capacity 仍是 0，所以会排队
const sent = con.send(1)

con.setCapacity(1)
await sent.getResult()
```
