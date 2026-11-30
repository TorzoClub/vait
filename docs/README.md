# vait 文档

`vait` 提供异步编程中的任务调度、等待、定时与状态管理工具。本页是文档索引，同时给出稳定性分级和 API 选择表。

## 稳定性定义

- **Stable**：从包入口导出，按公开 API 维护；文档和测试覆盖当前行为。
- **Legacy**：仍从 `vait/legacy` 子路径导出，行为保持，但不再主动增加能力；新代码优先使用 Stable 替代。
- **Deprecated**：不再从包入口导出，仅保留源码；不保证后续可用。
- **Experimental**：位于 `src/experimental/`，不从入口导出，不参与 tsc、ESLint 和测试，不保证兼容。

## API 选择

| 场景 | 推荐 | 稳定性 |
| --- | --- | --- |
| 轻量 async 批量执行（并发容量、FIFO 排队） | `Executor` | Stable |
| 长期提交同构任务、背压、退休、结构化结果 | `Conveyor` | Stable |
| 任务超时、外部 retire 联动、批量清理 | `ConveyorWithProcessingTimer` / `sendWithTimer` / `cleanupConveyor` | Stable |
| 手动完成或取消 Promise | `Wait` / `OuterPromise` | Stable |
| 延时、取消延时、可查询进度的定时器 | `timeout` / `rejectTimeout` / `Timer` | Stable |
| 可变引用、显式订阅、带校验/回调状态 | `Signal` / `Reference` / `Memory` | Stable |
| 已有 `Memo` / `WithValidating` / `ChangedSignal` 代码 | `Memo` / `WithValidating` / `ChangedSignal` | Legacy |
| 按 key 分组串行 | 每个 key 建一个 `Conveyor` | Stable |
| 已有 `Sequence` / `Concurrent` 代码 | `Sequence` / `Concurrent` | Legacy |
| 已有 `concurrentMap` 代码 | `concurrentMap` | Legacy |
| 消费任意迭代器（Legacy；数组可用 `Executor` + `Promise.all`） | `concurrency` / `concurrency.each` | Legacy |
| 已有 Queue 代码、队列信号、payload 映射 | `Queue` | Legacy |
| 需要 QueuePool 的 `pause` / `resume`，或已有 QueuePool 代码 | `QueuePool` | Legacy |
| 上下文、多命名事件 | `CreateContext` / `Event` | Deprecated |
| 实验性原型 | `src/experimental/` | Experimental |

`Executor()` 默认串行；`Executor({ capacity: n })` 用于固定并发；`setCapacity(n)` 用于动态调整。`Executor` 是独立的轻量调度器，不基于 `Conveyor`。`Sequence` / `Concurrent` / `concurrency` / `concurrentMap` 已归入 Legacy，源码与文档分别位于 `src/legacy/` 与 `docs/legacy/`，统一从 `vait/legacy` 导入；`Memo` / `WithValidating` / `ChangedSignal` 同样归入 Legacy、从 `vait/legacy` 导入，新代码使用 `Reference` / `Memory` / `Signal`。

## 文档目录

| 分组 | 文档 | 稳定性 | 内容 |
| --- | --- | --- | --- |
| 入门 | [安装与调用](./getting-started.md) | — | 环境要求、安装、引入、构建测试、命名约定 |
| 基础原语 | [基础异步原语](./primitives.md) | Stable | `OuterPromise`、`Wait`、`nextMicrotask`、`timeout`、`rejectTimeout` |
| 调度与并发 | [批量执行：Executor](./executor.md) | Stable | 独立轻量调度、capacity、FIFO、错误隔离 |
| API Reference | [定时器：Timer](./timer.md) | Stable | `set` / `cancel` / `countdown` / `elapsedTime` 与状态语义 |
| API Reference | [信号：Signal](./signal.md) | Stable | `Signal`、`Signal.once`、`Signal.wait` |
| API Reference | [可变引用：Reference](./reference.md) | Stable | `Reference`、`Reference.tuple`、raw 写入语义 |
| API Reference | [可观察状态：Memory](./memory.md) | Stable | `Memory`、初始校验、`onUpdated` 通知、错误与重入语义 |
| Legacy | [可观察状态：Memo](./legacy/memo.md) | Legacy | `Memo`、`WithValidating`、`ChangedSignal` |
| Guides | [任务编排：Conveyor](./conveyor.md) | Stable | capacity、backlogs_limit、SentTask、retire cause、排序、cleanup |
| Guides | [超时与清理：conveyor-helpers](./conveyor-helpers.md) | Stable | `cleanupConveyor`、`ConveyorWithProcessingTimer`、`sendWithTimer` 与 ConveyorTimer |
| Legacy | [串行执行：Sequence 与 Concurrent](./legacy/sequence.md) | Legacy | 串行执行与固定并发上限 |
| Legacy | [并发控制：concurrency / Valve / each / concurrentMap](./legacy/concurrency.md) | Legacy | 通用并发控制、动态并发上限、并发映射 |
| Legacy | [任务队列：Queue](./legacy/queue.md) | Legacy | `Queue`、`QueueSignal`、`WithPayload`、`runTask` |
| Legacy | [按 ID 分组：QueuePool](./legacy/queue-pool.md) | Legacy | 按 ID 分组、组内串行、暂停与恢复 |
| — | [综合示例](./examples.md) | — | 任务编排、批处理、等待与超时、可观察状态 |
| — | [迁移与变更记录](./migration.md) | — | 5.0.0 相对 4.3.0 的变更、Legacy / Deprecated 迁移、版本说明 |
| 附录 | [上下文与事件](./deprecated/context-event.md) | Deprecated | `CreateContext`、`Event` |
| 附录 | [实验场](./experimental.md) | Experimental | `src/experimental/` 的边界 |
