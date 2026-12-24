# vait 文档

`vait` 提供异步编程中的任务调度、等待、定时与状态管理工具。本页只负责稳定性分级、场景选择和页面导航。

## 稳定性

- **Stable**：从包入口导出，按公开 API 维护。
- **Legacy**：从 `vait/legacy` 导入，行为保持，不再主动扩展。
- **Deprecated**：不再从入口导出，仅保留源码。
- **Experimental**：位于 `src/experimental/`，不保证兼容。

## 按场景选择

| 场景 | 推荐 |
| --- | --- |
| 一次性、逻辑各不相同的 async 批处理 | [`Executor`](./executor.md) |
| 长期同构任务、背压、retire、结构化结果 | [`Conveyor`](./conveyor.md) |
| Promise 桥接、等待、简单延时 | [`Wait` / `OuterPromise`](./primitives.md) / [`Timer.wait`](./timer.md) |
| 可取消、可查询、可调整的定时器 | [`Timer`](./timer.md) |
| 状态、订阅、校验 | [`Signal`](./signal.md) / [`Reference`](./reference.md) / [`Memory`](./memory.md) |
| 维护旧代码 | [Legacy 文档](#legacy) |
| 避免常见误用 | [反模式与误用](./anti-patterns.md) |

## 文档目录

| 分组 | 文档 | 说明 |
| --- | --- | --- |
| 入门 | [安装与调用](./getting-started.md) | 环境、安装、引入、构建 |
| Stable API | [基础异步原语](./primitives.md) | `OuterPromise`、`Wait`、`nextMicrotask` |
| Stable API | [批量执行：Executor](./executor.md) | capacity、FIFO、错误隔离、`waitIdle`、`runExclusive` |
| Stable API | [定时器：Timer](./timer.md) | 实例 API、`Timer.wait`、`Timer.timeout` |
| Stable API | [信号：Signal](./signal.md) | 订阅、`once`、`wait`、触发结果 |
| Stable API | [可变引用：Reference](./reference.md) | raw 写入 |
| Stable API | [可观察状态：Memory](./memory.md) | checker、`onUpdated`、重入保护 |
| Guides | [任务编排：Conveyor](./conveyor.md) | capacity、backlog、send 结果、retire、cleanup |
| Guides | [Conveyor 超时写法](./conveyor-about-timeout.md) | Timer + `retireOne` 的组合 |
| Guides | [反模式与误用](./anti-patterns.md) | 不推荐的写法与替代方案 |
| 迁移 | [从 v4 迁移到 v5](./migration-from-v4.md) | 4.3.0 → 5.0.0 的变更 |
| Legacy | [串行执行：Sequence 与 Concurrent](./legacy/sequence.md) | 串行与固定并发 |
| Legacy | [并发控制：concurrency / Valve / each / concurrentMap](./legacy/concurrency.md) | 通用并发控制 |
| Legacy | [任务队列：Queue](./legacy/queue.md) | 队列、信号、payload |
| Legacy | [按 ID 分组：QueuePool](./legacy/queue-pool.md) | 组内串行、暂停与恢复 |
| Legacy | [可观察状态：Memo](./legacy/memo.md) | `Memo`、`WithValidating`、`ChangedSignal` |
| Legacy | [简单延时：timeout](./legacy/timeout.md) | `timeout(ms)`、`Promise<void>` |
| 附录 | [上下文与事件](./deprecated/context-event.md) | Deprecated API |
| 附录 | [实验场](./experimental.md) | 未定型原型 |

## Legacy

Legacy API 统一从 `vait/legacy` 导入；`vait` 主入口不再导出这些模块。新代码优先使用 Stable API。
