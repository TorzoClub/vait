# 简单延时：timeout（Legacy）

> **Legacy 警告**：`timeout` 仅为已有代码保留，不再作为 Stable API。新代码应使用 [`Timer.wait`](../timer.md) 或 [`Timer.timeout`](../timer.md)。

从 Legacy 子路径导入：

```ts
import { timeout } from 'vait/legacy'

await timeout(1000) // 1 秒后 resolve
```

## API

```ts
function timeout(ms: number): Promise<void>
```

`timeout(ms)` 只做一次简单延时：

- 到时后 resolve，值为 `undefined`；
- 不能取消；
- 不能查询剩余时间；
- 不能修改时长；
- 只是 `setTimeout` 的 Promise 包装。

需要取消、查询进度或动态调整时，使用 [`Timer`](../timer.md)：

```ts
await Timer.wait(1000)
```
