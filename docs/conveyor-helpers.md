# 清理：conveyor-helpers（Stable）

`conveyor-helpers` 只保留 Conveyor 的批量清理工具：

- `cleanupConveyor`：暂停并退休所有 waiting / processing 任务。

超时不再提供 helper，写法见 [Conveyor 超时写法](./conveyor-about-timeout.md)。

```ts
import { cleanupConveyor } from 'vait'
```

---

## cleanupConveyor

```ts
cleanupConveyor(con, cause?)
```

`destroy` 的组合替代：

1. `setCapacity(0)`；
2. 快照 waiting 与 processing；
3. 逐个 `retireOne`。

注意：

- 默认 cause 为 `'default'`；
- 可重复调用；
- 不会强制停止 processor；
- **不会关闭 Conveyor**。之后继续 `send` 仍会进入 waiting，需要重新提高 capacity 才会执行；
- 调用方如果不再使用实例，应移除自己的引用。

---

## 相关

- [`Conveyor`](./conveyor.md)
- [Conveyor 超时写法](./conveyor-about-timeout.md)
