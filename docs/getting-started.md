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
| `npm run lint` | ESLint；当前源码为 TypeScript，暂时没有 JS 检查目标 |
| `npm run lint-strict` | ESLint，警告也视为错误；同样没有 JS 检查目标 |
| `npm run build:type` | 生成 `types/*.d.ts` 与 `.d.cts`，并补齐相对导入扩展名（兼容 Node16/NodeNext） |
| `npm run build:vite` | 使用 Vite 打包 ESM（`.esm.js`）与 CJS（`.common.cjs`）产物 |
| `npm run build` | 依次执行类型生成与打包 |

## 通用约定

- **大写开头的是工厂函数**：`Wait()`、`Signal()`、`Reference()`、`Memory()`、`Timer()`、`Conveyor()`；`Executor` 直接返回调度函数。
- **小写开头的是普通函数**：`timeout`、`nextMicrotask`、`runTask`（Legacy）等。
- **元组返回值按位置解构**：`const [waiting, go] = Wait()`、`const [get, mutate] = Reference.tuple(0)`、`const [resolve, reject, promise] = OuterPromise()`。
- **监听和取消**：`Signal.receive` / `Signal.once` 返回取消函数；`Memory` 通过 `onUpdated` 接收通知。
- 具体错误语义由各模块页面负责，这里不重复展开；常见误用见 [反模式与误用](./anti-patterns.md)。

## 下一步

[文档索引](./README.md) 包含稳定性分级、API 选择表和按主题组织的目录。
