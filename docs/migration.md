# 迁移与变更记录

本页记录能从当前仓库确认的 v5 变更，以及与 Legacy / Deprecated 模块相关的迁移说明。

更早的 v2 / v3 公开 API 与当前版本差异较大，不提供逐项迁移表；升级时应以当前文档和 `src/index.ts` 的导出为准。

## v5

- **新增 `Reference`**：最小可变引用，只有 `get` / `mutate` 与 `Reference.tuple`，不做校验、不发出通知。详见 [`Reference`](./reference.md)。
- **新增 `Memory`**：在 `Reference` 之上的安全状态容器，构造时可声明 checker 与 `onUpdated` 回调，支持初始值校验、变更通知与重入保护。详见 [`Memory`](./memory.md)。
- **`nextTick` 归为 Deprecated**：源码移至 `src/deprecated/next-tick.ts`，不再从包入口导出；新代码使用 [`nextMicrotask`](./primitives.md#nextmicrotask)，实现仍为 `Promise.resolve()`，但名称明确表示微任务。
- **Signal 触发 API 调整**：`trigger` 现在执行全部监听器并返回 `TriggerResult`（错误在 `errors` 中），新增 `triggerWithFailfast`；移除 `triggerCareError` 与 `SignalError`。同时，在监听器内重入触发同一个 Signal 会抛 `SignalReentrancyError`，该错误会被外层触发收集。详见 [`Signal`](./signal.md)。
- **`Memo` / `WithValidating` / `ChangedSignal` 归为 Legacy**：源码移动到 `src/legacy/memo.ts`，文档移动到 [`docs/legacy/memo.md`](./legacy/memo.md)，仍从包入口导出，行为保持，但不再主动增加能力。新代码使用 `Reference` / `Memory` / `Signal`。
- **`Conveyor` 升级为 v2**：`send` 返回 `SentTask`（含 `id` 和幂等 `getResult()`）；`setValve` 更名为 `setCapacity`；新增 `RetireCauseOf`、`retire_signal`、`cleanupConveyor` 和一次性 `backlogsSorting`。移除内置 waiting / processing timeout、`destroy`、`destroyed/*`、processor 生命周期信号和 `Conveyor.getTaskIDByPromise`。详见 [`Conveyor`](./conveyor.md)。
- **`Executor` 重构**：不再基于 Conveyor，改用内部 TaskScheduler。options 只保留 `capacity`（默认 1），实例方法改为 `setCapacity(n)`；移除 `concurrency`、`backlogs_limit`、`waiting_timeout`、`processing_timeout`、`setConcurrency`、`destroy` 和 `conveyor`。任务失败以原始错误 reject。详见 [`Executor`](./executor.md)。
- **移除内部 `TaskRunner`**：由 `TaskScheduler` 取代。
- **移除旧 `ConveyorTimer`**：Conveyor 不再内置超时；公共 `Timer` 保持不变。
- **`Queue` / `QueuePool` 归为 Legacy**：源码位于 `src/legacy/`，仍从包入口导出，行为保持，但不再主动增加能力。新代码优先使用 `Conveyor` 或 `Executor`；现有代码见 [`Queue`](./legacy/queue.md) 与 [`QueuePool`](./legacy/queue-pool.md)。
- **`Sequence` / `Concurrent` / `concurrency` / `concurrentMap` 归为 Legacy**：源码移动到 `src/legacy/`，文档移动到 [`docs/legacy/sequence.md`](./legacy/sequence.md) 与 [`docs/legacy/concurrency.md`](./legacy/concurrency.md)，仍从包入口导出。新代码使用 `Executor` / `Conveyor`。直接从 `vait/src/...` 深层路径引入的代码需要改到 `vait/src/legacy/...`。
- **`Conveyor` 实例不可变**：`Conveyor()` 返回的实例和 `SentTask`、`Task` 视图均为只读/冻结对象；内部状态通过方法调用变化。
- **`CreateContext` / `Event` 归为 Deprecated**：源码位于 `src/deprecated/`，不再从包入口导出。`import { CreateContext } from 'vait'` 和 `import { Event } from 'vait'` 不可用；详情见 [上下文与事件](./deprecated/context-event.md)。
- **`OutterPromise` 更名为 `OuterPromise`**：使用旧名称的代码需要更新导入。
- **Conveyor 结果字段使用 `scene`**：当前结算结果为 `done`、`overflow`、`processor_failure`、`retired/in_waiting`、`retired/in_processing`。状态为 `waiting`、`processing`、`done`、`failure`、`retired/in_waiting`、`retired/in_processing`。
- **包目标调整**：`package.json` 声明 Node.js ≥ 20；Vite 构建目标为 ECMAScript 2023。

> `scene` 字段和路径式状态字符串只影响使用过 v5 预发布版本的代码；从更早版本直接升级时，应以当前文档中的 API 为准。

## Conveyor / Executor 旧 API 迁移

| 旧写法 | 新写法 |
| --- | --- |
| `con.setValve(n)` | `con.setCapacity(n)` |
| `await con.send(p)` | `const sent = con.send(p); await sent.getResult()` |
| `Conveyor.getTaskIDByPromise(p)` | 直接使用 `sent.id` |
| processor `{ abort_signal }` | processor `{ retire_signal }` |
| `retireOne(id)` | `retireOne(id, { cause })`；默认 cause 为 `'default'` |
| `setWaitingTimeout` / `setProcessingTimeout` | 用 `Timer` + `retireOne` 组合 |
| `destroy()` | `cleanupConveyor(con, cause)` |
| `destroyed/*` 状态 | 无此状态；cleanup 后为 `retired/*` |
| `Executor({ concurrency })` | `Executor({ capacity })` |
| `executor.setConcurrency(n)` | `executor.setCapacity(n)` |
| `executor.conveyor` / `executor.destroy()` | 不存在；需要生命周期时改用 Conveyor |
| `Executor({ backlogs_limit / waiting_timeout / processing_timeout })` | 不存在；Executor 只负责轻量并发批处理 |

## Memo → Reference / Memory 迁移

`Memo` 的 API 依赖数组中的带 `type` 函数对象、可变函数身份、`splice` 与 brand 等 JS 魔法，并把 watch / validator / forward / WithValidating 等生命周期与隐式代理耦合在同一个容器里。新设计将它们拆成：

- `Reference`：只负责原始可变引用，更新只有静态类型检查、不可订阅；
- `Memory`：负责安全、可校验、可回调的状态更新；
- `Signal`：负责显式订阅。

| 旧 Memo 用法 | 新写法 |
| --- | --- |
| `Memo(v)` + `[get, set]`，只需要可变值 | `Reference(v)` + `get` / `mutate`，或 `Reference.tuple(v)` |
| `Memo(v)`，需要安全更新 | `Memory(v)` + `memory.get()` / `memory.update()` |
| `Memory(v, { sig_updated: sig })` | `Memory(v, { onUpdated: value => sig.trigger(value) })` |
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
- `Memory` 的旧 `sig_updated` 选项已移除；迁移到 `onUpdated`。

## 版本说明

- `package.json` 的版本是 v5.0.0，版本号以该文件为准。
- 仓库中的 git tag 可能滞后于 `package.json`，不应当用 tag 判断当前发布版本。
- `dist/` 与 `types/` 是构建产物，不提交到仓库；本地使用或发布前需要执行 `npm run build`。
- 本页同时承担 v5 变更记录；不单独维护根级 `CHANGELOG.md`，避免两处内容不同步。
