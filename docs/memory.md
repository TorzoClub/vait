# 可观察状态：Memory（Stable）

`Memory` 是“安全、可靠且可订阅”的状态容器：写入可以带校验，变更可以通过 `Signal` 订阅，并禁止重入写入。它建立在 [`Reference`](./reference.md) 之上，但对更新做了受控处理。

```ts
import { Memory } from 'vait'

const count = Memory(0)

count.get()       // 0
count.update(1)   // undefined
count.get()       // 1
```

## API

```ts
type MemoryChecker<V> = (v: V) => void

type Memory<V> = Readonly<{
  get(): V
  update(v: V): void
}>

type MemoryOptions<V> = Readonly<{
  checker?: MemoryChecker<V>
  sig_updated?: Signal<V>
}>
```

| 成员 | 说明 |
| --- | --- |
| `Memory(init, options?)` | 创建 Memory；构造时立即用 checker 校验初值 |
| `get(): V` | 读取当前值 |
| `update(v): void` | 校验通过后写入，并通知 `sig_updated` |
| `checker` | 可选；非法值通过**抛错**拒绝，返回值不使用 |
| `sig_updated` | 可选；写入成功后以新值触发该 Signal |

`Memory` 对象是只读类型；所有写入都经过 `update`。`update` 返回 `undefined`。

## 初始值校验

`checker` 在构造时立即对初值执行一次；不通过则直接抛出 checker 自己的错误，不会创建实例，也不会触发信号。

```ts
const count = Memory(0, {
  checker: v => {
    if (!Number.isInteger(v) || v < 0) {
      throw new RangeError('count must be a non-negative integer')
    }
  },
})
```

`checker` 只负责“抛错拒绝”，**不使用返回值**。旧 Memo 那种 `return '错误信息'` 的校验器不会生效，迁移时应改成 `throw`。

同一个 Memory 只有一个 checker；需要多个规则时在构造时显式组合：

```ts
const count = Memory(0, {
  checker: v => {
    assertInteger(v)
    assertNonNegative(v)
  },
})
```

## 变更通知

`update` 的顺序是：

1. 重入检查；
2. 执行 checker（若存在）；
3. 写入新值；
4. 以新值触发 `sig_updated`（若存在）。

监听器总是能读到已经写入的新值：

```ts
import { Memory, Signal } from 'vait'

const changed = Signal<number>()
const count = Memory(0, { sig_updated: changed })

changed.receive(v => {
  console.log(v, count.get()) // 1 1
})

count.update(1)
```

即使新旧值相同，checker 与信号仍会执行；`Memory` 不做相等判断。

`Memory` 的构造过程本身不触发信号。

## 错误语义

### checker 抛错

checker 抛出的错误原样向上抛，值不变，信号不触发。`Memory` 不会把 checker 错误包成 `MemoryError`。

### 重入

在 `update` 执行期间（checker 内或信号监听器内）再次调用同一个 `Memory.update` 会抛 `MemoryError`：

- checker 内重入：值不变，`MemoryError` 直接向上抛；
- 信号监听器内重入：值已经写入，`Signal` 会捕获内层 `MemoryError` 并放入 `TriggerResult.errors`，`Memory` 通过 `console.warn` 输出，**外层 `update` 不抛错**。

### 观察者错误

值在通知前已经提交。`Memory` 调用 `sig_updated.trigger(new_val)` 并检查返回的 `TriggerResult`：

- `scene === 'done'`：没有监听器错误；
- `scene === 'has_error'`：遍历 `errors`，逐个判断并 `console.warn`：
  - 若错误是 `MemoryError`（监听器内重入），输出重入警告；
  - 否则视为监听器的内部错误，输出 handler 错误警告。

**观察者错误不会回滚已写入的值，也不会中断其他监听器。** 这是 `Memory` 与 Legacy `Memo` 的重要差异；`Signal.trigger` 会执行完所有监听器并收集错误，Memory 只负责分类打印。

```ts
import { Memory, Signal } from 'vait'

const changed = Signal<number>()
const memory = Memory(0, { sig_updated: changed })
const original = new Error('observer failed')

changed.receive(() => { throw original })

memory.update(1) // 不抛错；console.warn 输出 handler 错误
memory.get()     // 1；写入已提交
```

`MemoryError` 用于重入；观察者错误不再被重新包装为 `MemoryError`，而是由 `Signal` 原样收集后由 `Memory` 打印。checker 的错误保持原样。

## 与 Memo 的迁移

Memo 已归入 Legacy，详见 [Memo（Legacy）](./legacy/memo.md) 与 [迁移与变更记录](./migration.md)。

| Memo | Memory / Reference 替代 |
| --- | --- |
| `Memo(v)` + `[get, set]`，仅需要可变引用 | `Reference(v)` + `get` / `mutate` |
| `Memo(v)`，需要安全更新 | `Memory(v)` + `get` / `update` |
| `Memo.watch(m, fn)` | 创建 `Signal`，作为 `sig_updated` 传入；`sig.receive(fn)` |
| `Memo.addValidator` / `WithValidating` | 构造时的 `checker`；多个规则手工组合 |
| `Memo.forward(from, to)` | `from` 的变更 Signal `.receive(v => to.update(v))` |
| `ChangedSignal(m)` | Memory 的 `sig_updated` 就是可写入并触发的变更信号 |
| `MemoError` | 重入为 `MemoryError`；观察者错误由 `console.warn` 输出；checker 错误原样抛出 |

`Memory` 不提供代理式的 `WithValidating`，也不支持动态增删 checker。这是为了去掉 Memo 的生命周期与隐式代理；需要组合行为时，用显式的 Signal 订阅和组合 checker。
