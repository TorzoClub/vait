# 可变引用：Reference（Stable）

`Reference` 是最小可变引用：只提供取值与写入，不做校验、不发出通知，也没有生命周期。

```ts
import { Reference } from 'vait'

const ref = Reference(0)

ref.get()      // 0
ref.mutate(1)  // undefined
ref.get()      // 1
```

## API

| 成员 | 说明 |
| --- | --- |
| `get(): V` | 读取当前值 |
| `mutate(v: V): void` | 直接替换当前值，无校验、无通知 |
| `Reference.tuple(v)` | 返回 `[get, mutate, ref]`，便于解构，同时保留 Reference 实例 |

`mutate` 是同步的普通写入，返回 `undefined`。它只保证 TypeScript 层面的参数类型，不保证值在运行时合法，也不会通知任何订阅者。

```ts
const [get, mutate, ref] = Reference.tuple(0)

get()      // 0
mutate(1)  // undefined
get()      // 1
ref.get()  // 1，和 get 共享同一个 Reference
```

`get` / `mutate` 都是闭包函数，从对象上解构后仍可独立使用：

```ts
const ref = Reference(0)
const { get, mutate } = ref

mutate(2)
get() // 2
```

## Reference 与 Memory 的选择

| 需求 | 使用 |
| --- | --- |
| 只需要一个可替换的可变值 | `Reference` |
| 写入前需要校验 | `Memory` + checker |
| 写入后需要回调通知 | `Memory` + `onUpdated` |
| 需要重入保护与统一错误类型 | `Memory` |

两者的命名差异是有意设计：

- `Reference.mutate` 表示“纯粹的变化”：只有静态类型检查，更新不可靠、不可订阅；
- [`Memory.update`](./memory.md) 表示“受控的变化”：可能带 checker 与 `onUpdated` 通知，是安全可靠且可通知的“记忆”。

如果一处状态会被多个模块写入、需要拒绝非法值或需要接收写入通知，应使用 `Memory`，不要用 `Reference` 自行拼装校验与通知。

## 细节

- 值按引用保存，不做拷贝；对象被原地修改时，`get()` 能读到修改。
- 不同 `Reference` 实例互相独立。
- 对象类型是只读的，但写入通过 `mutate` 完成。
- `Reference` 不提供 `trans`、watch、checker 或取消函数。
