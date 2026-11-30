# 安装与调用

## 环境要求

- 运行时：Node.js ≥ 20（对应 `package.json` 的 `engines.node`）。
- 构建和测试：Node.js ≥ 22.12（Vite 8 / Vitest 5.1 的要求；CI 覆盖 Node 22 与 24）。
- 运行时需要支持 Promise；打包产物面向 ECMAScript 2023+。
- 类型检查与声明生成使用 TypeScript 7。
- 类型声明由构建生成到 `types/index.d.ts`，仓库不提交该产物。

## 安装

```bash
npm install --save vait
# 或
yarn add vait
```

## 引入方式

### ES Module / TypeScript

```ts
import { timeout, Executor, Signal, Wait } from 'vait'
import { Queue } from 'vait/legacy'
```

### CommonJS

```js
const { timeout, Wait } = require('vait')
const { QueuePool } = require('vait/legacy')
```

### 包入口字段

| 字段 | 值 / 文件 | 说明 |
| --- | --- | --- |
| `type` | `"module"` | `.js` 默认按 ESM 解析 |
| `main` | `./dist/vait.common.cjs` | CommonJS 入口 |
| `module` | `./dist/vait.esm.js` | ESM 入口 |
| `types` | `./types/index.d.ts` | 类型声明，构建后生成 |
| `exports` | `"."` / `"./legacy"` | 包入口与 Legacy 子路径映射 |
| `sideEffects` | `false` | 模块无导入副作用，允许 tree-shaking |

Legacy 模块不再从包入口导出，改用 `vait/legacy` 子路径，例如 `import { Queue } from 'vait/legacy'`。该子路径对应 `dist/vait.legacy.esm.js` / `dist/vait.legacy.common.cjs` 和 `types/legacy/index.d.ts`。

ESM 使用 `.d.ts` 声明，CJS 使用 `.d.cts` 声明，分别由 `exports` 的 `import` / `require` 类型条件解析，兼容 Node16/NodeNext。

`dist/` 与 `types/` 是构建产物，不提交到仓库；本地使用或发布前需要先执行构建。

### 直接从源码引入

```ts
import { Executor } from './src' // 等价于 ./src/index.ts
```

`src/deprecated/` 和 `src/experimental/` 下的模块不从包入口导出，也不建议直接用于业务代码；边界见 [文档索引](./README.md)。

## 构建与测试

| 命令 | 作用 |
| --- | --- |
| `npm test` | 运行 Vitest 测试（覆盖率已启用） |
| `npm run test-watch` | 监听 `src/` 下的测试 |
| `npm run runtsc` | 类型检查（`tsc --noEmit`，TypeScript 7） |
| `npm run lint` | ESLint，当前只检查 JavaScript 文件 |
| `npm run lint-strict` | ESLint，警告也视为错误 |
| `npm run build:type` | 生成 `types/*.d.ts` 与 `.d.cts`，并补齐相对导入扩展名（兼容 Node16/NodeNext） |
| `npm run build:vite` | 使用 Vite 打包 ESM（`.esm.js`）与 CJS（`.common.cjs`）产物 |
| `npm run build` | 依次执行类型生成与打包 |

## 命名与设计约定

1. **大写开头的是工厂函数**：`Wait()`、`Signal()`、`Reference()`、`Memory()`、`Timer()`、`Conveyor()` 返回对象或元组；`Executor` 直接返回函数。`Conveyor` 的并发配置方法是 `setCapacity(n)`。`Queue()`、`Memo()`、`Sequence`、`Concurrent` 属于 Legacy，从 `vait/legacy` 导入，同样按此约定。
2. **小写开头的是普通函数**：`timeout`、`nextMicrotask`、`runTask`、`concurrency`（Legacy）、`concurrentMap`（Legacy）。
3. **元组返回值按位置解构**：`const [waiting, go] = Wait()`、`const [get, mutate] = Reference.tuple(0)`、`const [resolve, reject, promise] = OuterPromise()`。`Memory` 返回对象，使用 `memory.get()` / `memory.update()`。
4. **注册监听返回取消函数**：`Signal.receive`、`Signal.once` 返回 `() => void`；`Memory` 通过构造选项 `onUpdated` 接收变更回调，不返回取消函数。Legacy `Memo.watch` / `Memo.addValidator` / `Memo.forward` 的约定保持不变。
5. **错误策略**：队列和任务池里单个任务失败不会中断整体；`Signal.trigger` 执行全部监听器并返回 `TriggerResult`（监听器错误在 `errors` 中），需要遇到首个错误即停止时使用 `triggerWithFailfast`；在监听器内重入触发同一个 Signal 会抛 `SignalReentrancyError`；`Memory` 的普通 `onUpdated` 回调错误通过 `console.warn` 输出，不回滚已写入的值；`onUpdated` 内重入 `update` 会抛出 `MemoryReenteredError`，普通回调错误仅 `console.warn`；checker 错误保持原样，checker 内重入也抛 `MemoryReenteredError`；`concurrency`（Legacy）采用首个错误向外抛出的语义；`Conveyor` 将 processor 的错误作为 `processor_failure` 结果返回，而不是让 `getResult()` reject；`Executor` 则把任务错误原样 reject。`Conveyor` 不再提供 timeout / destroy / processor 生命周期信号，需要时用 `Timer`、`retireOne` 或 `cleanupConveyor` 组合。
6. **`task` 不返回 Promise**：`Queue.task`、`QueuePool.addTask` 返回 `void`；需要结果时使用 `runTask`，或使用 `Conveyor.send()` 返回的 `SentTask.getResult()`。

## 下一步

[文档索引](./README.md) 包含稳定性分级、API 选择表和按主题组织的目录。
