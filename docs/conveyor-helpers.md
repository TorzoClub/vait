# 超时与清理：conveyor-helpers（Stable）

`conveyor-helpers` 是 `Conveyor` 的配套工具，不内置到 Conveyor 本身：

- `cleanupConveyor`：暂停并清理所有 waiting / processing 任务；
- `ProcessorWithTimer`：给 processor 增加执行阶段超时；
- `sendWithTimer`：发送任务时启动超时，覆盖 waiting / processing。

```ts
import {
  cleanupConveyor,
  Memory,
  ProcessorWithTimer,
  sendWithTimer,
} from 'vait'
```

---

## cleanupConveyor

```ts
cleanupConveyor(con, cause?)
```

`destroy` 的组合替代：

1. `setCapacity(0)`；
2. 快照 waiting 与 processing；
3. 逐个 `retireOne`。

注意：

- 默认 cause 为 `'default'`；
- 可重复调用；
- 不会强制停止 processor；
- **不会关闭 Conveyor**。之后继续 `send` 仍会进入 waiting，需要重新提高 capacity 才会执行；
- 调用方如果需要完全丢弃实例，应在 cleanup 后移除自己的引用。

---

## 超时时间：TimeValue

```ts
type TimeValue = number | Memory<number>
```

只接受两类值：

| 值 | 含义 |
| --- | --- |
| `-1` | 禁用超时，不创建 Timer |
| 正安全整数 | 超时毫秒数 |

`0`、`Infinity`、其他负数、小数和 `NaN` 都会被拒绝。

传 `Memory<number>` 时：

- 运行中修改为正数，会更新当前计时；
- 改成 `-1`，取消当前 Timer；
- 从 `-1` 改回正数，从恢复时刻重新开始计时；
- 非法值会由 `Memory` 捕获并 `console.warn`，已有的 Timer 不会被取消。

`Timer` 本身仍只接受非负安全整数；helper 不会把 `-1`、`0` 或 `Infinity` 传给 Timer。

---

## ProcessorWithTimer

```ts
const con = Conveyor<number, void, 'timeout'>(
  ProcessorWithTimer<number, void, 'timeout'>({
    time: 1000,
    retire_cause: 'timeout',
    async processor(payload) {
      // ...
    },
  }),
)
```

从 **processor 开始执行** 时计时。processor 结束、抛错或任务结算时取消计时；外部 `retireOne` 也会通过结果取消计时。

`ProcessorWithTimer(options)`：

| 字段 | 说明 |
| --- | --- |
| `time` | 从 processor 开始执行算起；`-1` 不超时，正数为毫秒数；`number` 或 `Memory<number>` |
| `retire_cause` | 默认 `onTimeout` 使用的 cause，默认 `'default'` |
| `onTimeout(context)` | 超时回调；缺省等价于 `({ retireThis }) => retireThis({ cause: retire_cause })` |
| `processor` | 实际业务 processor，参数与返回值原样透传 |
| `clock` | 可选，自定义时间源，默认 `Date.now` |

返回的 processor 的 cause 泛型 `C` 应与目标 `Conveyor` 的 `C` 一致；不一致时 TypeScript 会拒绝。

```ts
const con = Conveyor<number, void, 'timeout' | 'other'>(
  ProcessorWithTimer<number, void, 'timeout' | 'other'>({
    time: Memory(3000),
    retire_cause: 'timeout',
    async processor(payload) {
      // ...
    },
  }),
)
```

---

## sendWithTimer

```ts
const task = sendWithTimer(con, payload, {
  time: 1000,
  retire_cause: 'timeout',
})

const result = await task.getResult()
```

从 **send** 时开始计时，覆盖 waiting 和 processing 两个阶段。返回值与 `con.send` 相同，可以直接 `await sent.getResult()`。

`sendWithTimer(con, payload, options)`：

| 字段 | 说明 |
| --- | --- |
| `time` | 从 send 算起；`-1` 不超时，正数为毫秒数；`number` 或 `Memory<number>` |
| `retire_cause` | 默认 `onTimeout` 使用的 cause，默认 `'default'` |
| `onTimeout(context)` | 超时回调；缺省等价于 `({ retireThis }) => retireThis({ cause: retire_cause })` |
| `clock` | 可选，自定义时间源，默认 `Date.now` |

非法初始 `time` 会在 `send` 之前同步抛错，不会留下已入队任务。

overflow 的 handle 不在任务池中，`sendWithTimer` 通过 `sent.getResult()` 取消计时；overflow 不需要 timeout 回调。

---

## onTimeout 上下文

```ts
type TimeoutContext<Payload, C extends string> = Readonly<{
  retireThis: RetireThis<C>
  payload: Payload
  elapsed_time: number
}>
```

| 字段 | 说明 |
| --- | --- |
| `retireThis(opts?)` | 退休当前任务，等价于对该任务调用 `retireOne`；接受 `{ cause }` 或裸 `cause` |
| `payload` | 当前任务的 payload |
| `elapsed_time` | 从本次计时开始到触发经过的毫秒数 |

`onTimeout` 可以选择不退休，例如条件判断后放过任务；此时任务照常执行。

---

## 结果与 cause

超时没有独立的 `scene: 'timeout'`。它通过 retire 表达：

```ts
{
  scene: 'retired/in_waiting' | 'retired/in_processing',
  cause: <用户设置的 retire_cause 或 onTimeout 中的 cause>
}
```

cause 完全由使用方决定，库不假设固定值；需要分类时请使用自己的常量：

```ts
const MY_TIMEOUT = 'my-timeout'

const result = await task.getResult()
const is_timeout =
  (result.scene === 'retired/in_waiting' ||
   result.scene === 'retired/in_processing') &&
  result.cause === MY_TIMEOUT
```

---

## 与 Timer 的关系

helper 内部使用 [`Timer`](./timer.md) 进行有限时长计时：

- `-1` 表示不创建 Timer；
- 正数创建/更新 Timer；
- 任何任务结果都会取消 Timer（`ProcessorWithTimer` 通过 `getResultByHandle`，`sendWithTimer` 通过 `SentTask.getResult()`）；
- 不会把 `Infinity` 传给 `setTimeout`。

不使用时也可以手动组合 `Timer` 与 `retireOne`，但需要自行处理等待阶段、外部 retire、overflow 和 Memory 更新。

---

## 相关

- [`Conveyor`](./conveyor.md)
- [`Timer`](./timer.md)
- [`Memory`](./memory.md)
