# TODOS

这里记录暂缓处理的工程改进。完成一项后勾选，并在提交信息里注明对应条目。

## 发布工程与包元数据（P2）

- [x] `package.json` 增加 `engines`：`"node": ">=20"`（与 [安装与调用方式](./docs/getting-started.md) 的环境要求保持一致）。
- [x] 增加 `exports` 映射：`"."` 与 `"./legacy"` 的 `import` / `require` / `types` 分别指向 ESM、CJS、声明文件；Legacy 模块改从 `vait/legacy` 导入。已用 Node CJS、Node ESM、tsc 和 Vite 构建验证。
- [x] 用 `types` 字段指向 `./types/index.d.ts`，并通过 `exports` 为 `vait/legacy` 提供子路径声明；构建后为 ESM 声明补 `.js`、为 CJS 生成 `.d.cts`，已用 ESM/CJS 的 `node16`、`nodenext` 和 `bundler` 验证。
- [x] 增加 `"sideEffects": false`：库本身是纯函数 / 工厂，没有导入副作用。
- [ ] 处理 git tag 与版本号不一致：最新 tag 仍为 `v2.4.0`，而 `package.json` 已是 `5.0.0`；至少补 `v5.0.0`，或补齐历史版本 tag。
- [ ] 增加 release workflow：tag 触发 build + test + npm publish，并在发布前校验 `dist` / `types` 与 `src` 一致。
- 备注：`dist/`、`types/` 是本地构建产物（已被 `.gitignore` 忽略），可能落后于 `src/`；发布前必须执行 `npm run build`。

## API 命名与类型导出（P3）

- [x] Conveyor 积压 API 拼写统一为 `backlogs`（`getBacklogs`；未发布，直接改名）。
- [x] 导出 `TaskID`、`Task`，让使用者在声明层能命名这些类型；`TaskStatus`、`RetireResult`、`SentTask`、`RetireSignal` 等也已导出。`Conveyor.getTaskIDByPromise` 已移除，由 `SentTask.id` 取代。
- [x] 验收：`npm run runtsc`、`npm test` 通过；破坏性变更写入变更日志。

## 相关

- `Conveyor` 的当前行为与已知边界见 [任务编排：Conveyor](./docs/conveyor.md)；`retireOne` 对执行中任务的结算语义若需要调整，应单独立项。
