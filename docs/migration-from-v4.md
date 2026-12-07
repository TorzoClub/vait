# 从 v4 迁移到 v5

本页以提交 `fe5cac2091b38517c8c0a1b6042bd73c776f53f4`（`package.json` 版本 `4.3.0`）为基准，记录升级到 v5（`5.0.0`）的差异。

本页覆盖 `4.3.0` 与 `5.0.0` 之间的公开 API 差异，不记录开发过程中的中间版本，也不为更早版本提供逐项迁移表；升级时以 v5 的文档和 `src/index.ts` 的导出为准。

---

## 破坏性变更

### Signal

`Signal` 的触发行为从 4.3.0 起有变化：

- `trigger` 不再返回 `void`，而是返回 `TriggerResult`：
  - 没有监听器错误时返回 `{ scene: 'done' }`；
  - 有错误时返回 `{ scene: 'has_error', errors }`。
- 旧的 `trigger` 会忽略监听器错误并通过 `console.warn` 提示；当前 `trigger` 不打印警告，错误按发生顺序收集到 `errors`。
- `triggerCareError` 已移除，监听器错误改为进入 `TriggerResult.errors`。需要遇到首个错误就停止时使用 `triggerWithFailfast`。
- 当前 `SignalError` 是新的 Signal 使用错误类型，只用于重入和重复注册，不再用于包装监听器错误。
- 在监听器内重入触发同一个 `Signal` 会抛出 `SignalError`，`scene` 为 `'reentrancy'`；该错误会被外层触发收集。
- 同一个函数不能重复注册到同一个 `Signal`；重复 `receive` 会抛出 `SignalError`，`scene` 为 `'duplicate_handler'`。取消监听后可以重新注册。
- `Signal.once` / `Signal.wait` 的用法保持不变。

旧写法：

```ts
try {
  sig.triggerCareError()
} catch (error) {
  // 4.3.0：SignalError
}
```

当前写法：

```ts
const result = sig.triggerWithFailfast()
if (result.scene === 'has_error') {
  // result.errors 中是原始监听器错误
}
```

详见 [`Signal`](./signal.md)。

### Timer

4.3.0 的 `Timer` 是一次性的取消函数：

```ts
const cancel = Timer(1000, () => {
  console.log('timeout')
})
cancel()
```

当前 `Timer` 是有状态实例，需要传入时间源：

```ts
const timer = Timer(Date.now, () => {
  console.log('timeout')
})
timer.reset(1000)
timer.cancel()
```

- `Timer(ms, fn)` 不再支持；旧的 `CancelTimer` 类型也已移除。
- 当前 `Timer` 支持 `reset` / `cancel` / `countdown` / `elapsedTime`，并导出 `TimerState`。
- 新增静态方法 `Timer.timeout(ms, callback)` 和 `Timer.wait(ms)`：前者返回取消函数，后者返回 `Promise<void>`。
- `cancel` 后可以再次 `reset` 重新开始；`fired` 之后再调用 `reset` 会抛错。状态和参数校验详见 [`Timer`](./timer.md)。
- `timeout(ms)` 已移入 Legacy，需要时从 `vait/legacy` 导入；新代码使用 `Timer.wait(ms)`。`rejectTimeout` / `TimeoutRejected` 已移除。

### OutterPromise → OuterPromise

4.3.0 的 `OutterPromise` 已更正为 `OuterPromise`：

```ts
// 旧
import { OutterPromise } from 'vait'

// 新
import { OuterPromise } from 'vait'
```

旧名称不再导出；`OuterPromise` 的元组顺序和用法不变。详见 [基础异步原语](./primitives.md#outerpromise)。

### nextTick → nextMicrotask

4.3.0 导出的 `nextTick` 已更名为 `nextMicrotask`：

```ts
// 旧
import { nextTick } from 'vait'
await nextTick()

// 新
import { nextMicrotask } from 'vait'
await nextMicrotask()
```

两者实现都是 `Promise.resolve()`。`nextTick` 已移至 `src/deprecated/next-tick.ts`，不再从包入口导出。详见 [基础异步原语](./primitives.md#nextmicrotask)。

### Legacy 子路径

4.3.0 中 `Queue`、`Memo` 等 Legacy 模块从包入口导出；当前它们改为从 `vait/legacy` 子路径导出，不再从包入口导出：

```ts
// 旧
import { Queue } from 'vait'
import { Memo } from 'vait'

// 新
import { Queue } from 'vait/legacy'
import { Memo } from 'vait/legacy'
```

`vait/legacy` 覆盖所有 Legacy 导出，包括 `Queue`、`QueueSignal`、`QueueError`、`QueueWithSignal`、`QueueWithPayload`、`WithPayload`、`runTask`、`QueuePool`、`Sequence`、`Concurrent`、`concurrency`、`concurrentMap`、`Memo`、`MemoError`、`MemoGetter`、`MemoSetter`、`MemoLike`、`WithValidating`、`ChangedSignal`、`timeout` 和 `appendTypedFunc`。

`Signal`、`Wait`、`Timer` 等 Stable API 仍从 `vait` 导入；`timeout` 已归入 Legacy。

当前 `package.json` 的 `exports` 只暴露 `.` 和 `./legacy`；如果曾直接引用 `vait/src/...` 的内部路径，需要改用 `vait` 或 `vait/legacy`。

---

## 新增模块

以下模块在 4.3.0 中不存在，当前可以直接使用：

- **`Conveyor`**：长期任务编排，支持容量、积压上限、`SentTask.getResult()`、`getResultByHandle(handle)`、retire、`backlogsSorting` 和 `cleanupConveyor`。批量清理使用 `cleanupConveyor`；超时使用 `Timer` + `retireOne` 手写，详见 [Conveyor 超时写法](./conveyor-about-timeout.md)。Conveyor 本身不内置 timeout。详见 [`Conveyor`](./conveyor.md)。
- **`Executor`**：轻量并发批处理，支持 `capacity` / `setCapacity`。详见 [`Executor`](./executor.md)。
- **`Reference`**：最小可变引用。详见 [`Reference`](./reference.md)。
- **`Memory`**：带 checker、`onUpdated` 和重入保护的状态容器。详见 [`Memory`](./memory.md)。

4.3.0 没有 `Conveyor` / `Executor`，因此不存在 `setValve`、`abort_signal`、`destroy`、`setWaitingTimeout` 等旧接口的迁移；这些名称只出现在早期开发版本中，不属于 `4.3.0 → 5.0.0` 的迁移路径。

### Conveyor TaskHandle

`TaskHandle` 是对象，不再使用 Symbol，因此可以兼容旧环境的 `WeakMap`。字符串形式为 `ConveyorTask(desc=[[...]])`；`JSON.stringify` 会抛 `ConveyorError('TaskHandle cannot be serialized')`。

`Conveyor` 支持可选的 `desc` 函数：

```ts
const con = Conveyor(
  (payload: string) => payload,
  async (payload: string) => payload,
)

String(con.send('abc').handle) // ConveyorTask(desc=[[abc]])
```

只传 processor 时，`desc` 为 `"N/A"`：

```ts
const con = Conveyor(async () => {})
String(con.send('abc').handle) // ConveyorTask(desc=[[N/A]])
```

`desc` 的返回值会原样包含在 `[[...]]` 中。

---

## Legacy / Deprecated

### Queue / QueuePool / Sequence / Concurrent / concurrency / concurrentMap

这些模块从 `vait/legacy` 导出，行为保持，但源码和文档分别移入 `src/legacy/` 与 `docs/legacy/`，新代码优先使用 `Conveyor` / `Executor`：

- [`Queue`](./legacy/queue.md)
- [`QueuePool`](./legacy/queue-pool.md)
- [`Sequence` / `Concurrent`](./legacy/sequence.md)
- [`concurrency` / `concurrentMap`](./legacy/concurrency.md)

### Memo / WithValidating / ChangedSignal

`Memo` 从 `vait/legacy` 导出，行为和 API 保持，但源码移到 `src/legacy/memo.ts`，文档移到 [`docs/legacy/memo.md`](./legacy/memo.md)。新代码应使用 `Reference` / `Memory` / `Signal`。

`ChangedSignal` 依赖 `Signal`，因此监听器错误的传播方式随 `Signal` 调整：4.3.0 通过 `triggerCareError` 抛出 `SignalError`；当前通过 `triggerWithFailfast` 抛出首个监听器的原始错误。捕获 4.3.0 旧 `SignalError` 的代码需要按新行为调整；当前同名 `SignalError` 只表示 Signal 使用错误，不包装监听器错误。

### CreateContext / Event

`CreateContext` 在 4.3.0 中同样没有从包入口导出；源码从 `src/context.ts` 移到 `src/deprecated/context.ts`。`Event` 在 4.3.0 中不存在，当前也位于 `src/deprecated/` 且不从入口导出。

两者都不应从包入口导入；如需查阅，直接阅读 [`上下文与事件`](./deprecated/context-event.md)。

---

## Memo 到 Reference / Memory 的迁移

`Memo` 仍然可用，但它的 API 依赖数组中的带 `type` 函数对象、可变函数身份、`splice` 与 brand，并把 watch / validator / forward / WithValidating 等生命周期与隐式代理耦合在同一个容器里。当前设计将它们拆成：

- `Reference`：只负责原始可变引用，更新只有静态类型检查、不可订阅；
- `Memory`：负责安全、可校验、可回调的状态更新；
- `Signal`：负责显式订阅。

| 旧 Memo 用法 | 新写法 |
| --- | --- |
| `Memo(v)` + `[get, set]`，只需要可变值 | `Reference(v)` + `get` / `mutate`，或 `Reference.tuple(v)` |
| `Memo(v)`，需要安全更新 | `Memory(v)` + `memory.get()` / `memory.update()` |
| `Memo.watch(m, fn)` | `Memory(v, { onUpdated: fn })` |
| `Memo.addValidator(m, v => v < 0 ? '错误' : undefined)` | `Memory(v, { checker: v => { if (v < 0) throw new Error('错误') } })` |
| `WithValidating(base, validator)` | 直接构造带 checker 的 `Memory`；需要同步时用 `onUpdated` 回调转发 |
| `Memo.forward(from, to)` | `from` 的 `onUpdated` 回调中调用 `to.update(v)` |
| `ChangedSignal(m)` | 使用 `onUpdated` 回调；需要 Signal 时在回调中显式触发 |
| `MemoError` | 重入抛 `MemoryReenteredError`；`onUpdated` 内重入会继续向上抛；普通回调错误由 `console.warn` 输出，checker 错误保持原样 |

迁移时需要留意的语义差异：

- `Memory` 在**构造时**校验初始值；`Memo` 是在 `addValidator` / `WithValidating` 时校验当前值。
- `Memory` 的 checker 以抛错拒绝，不使用返回值；`Memo` 的“返回字符串表示失败”需要改写。
- `Memory` 先提交值再同步调用 `onUpdated`；普通回调错误由 `Memory` `console.warn`，不抛错、不回滚；`MemoryReenteredError` 会被重新抛出。`Memo` 曾在钩子抛错时回滚。
- `Memory` 在 checker 内重入 `update` 会抛 `MemoryReenteredError`；在 `onUpdated` 回调内重入也会抛出 `MemoryReenteredError`，异常向上传播。
- `Signal.trigger` 不再 `console.warn` 或抛出监听器错误，而是返回 `{ scene: 'has_error', errors }`；需要 fail-fast 时使用 `triggerWithFailfast`。
- `Memory` 只有一个构造时 checker，不支持动态增删或多个 checker；需要多个规则时在构造时组合。
- `Memory` 不提供 `WithValidating` 代理或 `forward` 静态方法；需要时用 `onUpdated` 回调显式组合。

---

## 工程与版本说明

- 基准版本：提交 `fe5cac2091b38517c8c0a1b6042bd73c776f53f4` 的 `package.json` 为 `4.3.0`。
- v5 的首个发布版本为 `5.0.0`；npm 上的实际版本以 registry 为准，仓库中的 git tag 可能滞后。
- 包改为 `"type": "module"`：ESM 是默认格式，CJS 产物使用显式 `.cjs` 扩展名。
- `package.json` 的 `exports` 暴露 `.` 与 `./legacy`；Legacy 模块通过 `vait/legacy` 导入，不再从包入口导出。
- 使用 `types` 字段指向 `./types/index.d.ts`；`vait/legacy` 的类型通过 `exports` 解析。构建后会为 ESM 声明补 `.js` 扩展名、为 CJS 声明生成 `.d.cts`，兼容 Node16/NodeNext 的两种模块解析。
- 设置 `"sideEffects": false`，允许 bundler 对纯模块做 tree-shaking。
- 构建与测试工具链从 Jest / Rollup / TypeScript 5 / ESLint 8 迁移到 Vitest / Vite / TypeScript 7 / ESLint 10。
- `package.json` 声明运行时 `engines.node >= 20`，构建目标为 ECMAScript 2023；构建和测试需要 Node.js ≥ 22.12。
- `dist/` 与 `types/` 是构建产物，不提交到仓库；本地使用或发布前需要执行 `npm run build`。
- 本页承担 `4.3.0 → 5.0.0` 的变更记录；不单独维护根级 `CHANGELOG.md`。
