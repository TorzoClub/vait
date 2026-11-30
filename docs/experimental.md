# 实验场（Experimental）

`src/experimental/` 用于尚未定型的原型和内部探索，不是稳定 API。

- 不从包入口导出，也不能通过包的子路径导入；只能在仓库内直接引用源码。
- 不参与 tsc 类型检查、ESLint 和测试。
- 接口、命名和行为可能在未通知的情况下变化，不保证兼容。
- 不应在依赖长期维护的生产代码中使用。

当前包含 `state.ts`（StateMachine / StateEffect 原型）和 `traffic.ts`（将 generator 路由到多个 Conveyor）等未定型代码。
