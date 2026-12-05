# 实验场（Experimental）

`src/experimental/` 用于尚未定型的原型和内部探索，不是稳定 API。

- 不从包入口导出，也不能通过包的子路径导入；只能在仓库内直接引用源码。
- 不参与 tsc 类型检查、ESLint 和测试。
- 接口、命名和行为可能在未通知的情况下变化，不保证兼容。
- 不应在依赖长期维护的生产代码中使用。

当前包含：

- `state.ts`：StateMachine / StateEffect 原型；
- `traffic.ts`：将 generator 路由到多个 Conveyor；
- `checker.ts`：Checker / Checker.run / Checker.toValidator / Checker.isChecker 校验器原型，支持 `.is()` 类型收窄和 `.desc()` 覆盖失败描述；
- `checker.demo.ts`：Checker 的示例用法，包含对象/数组/函数值比较等边界情况。

自定义 `Checker` 必须显式提供类型参数，例如 `Checker<boolean>('custom', predicate)`；省略时推导不出具体类型，`is()` 会被禁用。
