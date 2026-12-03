# 可观察状态：Memory（Stable）

`Memory` 是一个带校验和变更回调的状态容器：

- 写入可以带 `checker`；
- 写入成功后可以调用 `onUpdated(new_value)`；
- 禁止重入写入；
- 不接受外部直接 `set`。

它建立在 [`Reference`](./reference.md) 之上。

```ts
import { Memory } from 'vait'

const count = Memory(0, {
  onUpdated(new_value) {
    console.log('updated:', new_value)
  },
})

count.get()       // 0
count.update(1)   // 打印 updated: 1
count.get()       // 1
```

---

## API

```ts
type MemoryChecker<V> = (v: V) => void

type MemoryUpdatedCallback<V> = (new_value: V) => void

type MemoryOptions<V> = Readonly<{
  checker?: MemoryChecker<V>
  onUpdated?: MemoryUpdatedCallback<V>
}>

type Memory<V> = Readonly<{
  get(): V
  update(v: V): void
  watch(onUpdated: MemoryUpdatedCallback<V>): () => void
}>
```

| 成员 | 说明 |
| --- | --- |
| `Memory(init, options?)` | 创建 Memory；构造时立即用 checker 校验初值 |
| `get(): V` | 读取当前值 |
| `update(v): void` | 校验通过后写入，并调用 `onUpdated` 与 `watch` 订阅者 |
| `watch(fn): () => void` | 订阅后续更新，返回取消订阅函数；不会立刻回调当前值 |
| `checker` | 可选；非法值通过**抛错**拒绝 |
| `onUpdated` | 可选；写入成功后同步调用，接收新值 |

`Memory` 对象是只读类型；所有写入都经过 `update`。`update` 返回 `undefined`。

---

## 订阅更新：watch

`Memory` 支持在构造之后追加订阅，用于让其它模块跟随某个值变化（例如把超时时间做成可调整的 `Memory<number>`）：

```ts
const count = Memory(0)

const cancel = count.watch(new_value => {
  console.log('updated:', new_value)
})

count.update(1) // 打印 updated: 1
cancel()        // 取消订阅

count.update(2) // 不再打印
```

- `watch` 只订阅**之后**的更新，不会立刻回调当前值；
- 同一个函数重复 `watch` 只会生效一次（内部按函数引用去重）；
- 普通回调抛错时经 `console.warn` 报告，不影响其它监听器，也不会让 `update` 抛错；但回调内重入 `update` 会抛 `MemoryReenteredError`（与 `onUpdated` 相同）；
- 构造选项里的 `onUpdated` 与 `watch` 订阅者都会收到通知。

---

## 初始值校验

`checker` 在构造时立即对初值执行一次；不通过则直接抛出 checker 自己的错误，不会创建实例，也不会调用 `onUpdated`。

```ts
const count = Memory(0, {
  checker: value => {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError('count must be a non-negative integer')
    }
  },
})
```

`checker` 只负责“抛错拒绝”，**不使用返回值**。旧 Memo 那种 `return '错误信息'` 的校验器不会生效，迁移时应改成 `throw`。

同一个 Memory 只有一个 checker；需要多个规则时在构造时显式组合：

```ts
const count = Memory(0, {
  checker: value => {
    assertInteger(value)
    assertNonNegative(value)
  },
})
```

---

## 变更通知

`update` 的顺序是：

1. 重入检查；
2. 执行 checker（若存在）；
3. 写入新值；
4. 同步调用 `onUpdated(new_value)`（若存在）。

回调总是能读到已经写入的新值：

```ts
const count = Memory(0, {
  onUpdated(new_value) {
    console.log(new_value, count.get()) // 1 1
  },
})

count.update(1)
```

行为细节：

- `onUpdated` 在写入之后调用；
- 即使新旧值相同，`checker` 与 `onUpdated` 仍会执行；`Memory` 不做相等判断；
- 构造过程不会调用 `onUpdated`；
- `onUpdated` 是同步回调，不支持取消；
- 每个 Memory 只有一个 `onUpdated`。

需要多个观察者或可取消订阅时，可以在回调里显式组合 Signal：

```ts
const changed = Signal<number>()
const count = Memory(0, {
  onUpdated(value) {
    changed.trigger(value)
  },
})
```

---

## 错误语义

### checker 抛错

checker 抛出的错误原样向上抛，值不变，`onUpdated` 不调用。`Memory` 不会把 checker 错误包装成 `MemoryReenteredError`。

### 重入

在 `update` 执行期间再次调用同一个 `Memory.update` 会抛 `MemoryReenteredError`：

- checker 内重入：值不变，`MemoryReenteredError` 直接向上抛；
- `onUpdated` 内重入：值已经写入，`MemoryReenteredError` 会被重新抛给外层 `update`。

```ts
import { Memory, MemoryReenteredError } from 'vait'

let memory!: Memory<number>
memory = Memory(0, {
  onUpdated(value) {
    memory.update(value + 1)
  },
})

try {
  memory.update(1)
} catch (error) {
  console.log(error instanceof MemoryReenteredError) // true
}

console.log(memory.get()) // 1
```

### onUpdated 抛错

`onUpdated` 抛出的普通错误不会回滚已写入的值，也不会让外层 `update` 抛错：

```ts
const original = new Error('callback failed')
const memory = Memory(0, {
  onUpdated() {
    throw original
  },
})

memory.update(1)
// 不抛错；console.warn 输出 callback 错误
memory.get() // 1
```

`MemoryReenteredError` 专门表示重入。普通回调错误不会被包装成它，checker 的错误保持原样。

---

## 与 Memo 的迁移

Memo 已归入 Legacy，详见 [Memo（Legacy）](./legacy/memo.md) 与 [从 v4 迁移到 v5](./migration-from-v4.md)。

| Memo | Memory / Reference 替代 |
| --- | --- |
| `Memo(v)` + `[get, set]`，仅需要可变引用 | `Reference(v)` + `get` / `mutate` |
| `Memo(v)`，需要安全更新 | `Memory(v)` + `get` / `update` |
| `Memo.watch(m, fn)` | `Memory(v, { onUpdated: fn })` |
| `Memo.addValidator` / `WithValidating` | 构造时的 `checker`；多个规则手工组合 |
| `Memo.forward(from, to)` | `from` 的 `onUpdated` 中调用 `to.update(v)` |
| `ChangedSignal(m)` | 使用 `onUpdated` 回调；需要 Signal 时在回调里显式触发 |
| `MemoError` | 重入为 `MemoryReenteredError`；普通回调错误由 `console.warn` 输出；checker 错误原样抛出 |

`Memory` 不提供代理式的 `WithValidating`，也不支持动态增删 checker。这是为了去掉 Memo 的生命周期与隐式代理；需要组合行为时，用显式回调、Signal 和组合 checker。
