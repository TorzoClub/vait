# 可观察状态：Memo（Legacy）

> **遗留模块警告**：这是遗留模块，不会更新，并且存在瑕疵，不应该使用。仅保留给已有代码参考。

`Memo` 是一个「取值 / 设值 + 校验器 + 监听器」的最小状态容器。它仍以 Legacy 形式从 `vait/legacy` 子路径导出，保留给已有代码使用，但不再主动增加能力。

新代码应优先使用 [`Reference`](../reference.md)（只需要可变引用时）或 [`Memory`](../memory.md)（需要安全更新与变更通知时）。`Memo` 归入 Legacy 的原因：

- API 依赖较多 JS 魔法：数组内混放带 `type` 标记的函数、`splice` 重写数组、`Brand`，以及可被原地修改的函数对象身份；
- 生命周期较重：watch / validator 动态增删、`forward`、`WithValidating` 的代理层、`ChangedSignal` 的隐式转发，都会把多个行为耦合在一个容器里；
- 新设计把职责拆开：`Reference` 只负责原始可变引用，`Memory` 负责有校验、可回调的安全更新，`Signal` 负责显式订阅。相比 `Memo` 的隐式钩子与代理，组合方式更直接。

`Memo` 的行为和 API 未改动；迁移映射见 [从 v4 迁移到 v5](../migration-from-v4.md)。


```ts
import { Memo, MemoError, WithValidating, ChangedSignal } from 'vait/legacy'
```

---

## 基本用法

```ts
const m = Memo(0)
const [get, set] = m

get() // 0
set(9)
get() // 9
```

也可以使用静态方法：

```ts
Memo.value(m)      // 取值
Memo.change(m, 9)  // 设值
Memo.getGetter(m)  // 取出 getter
Memo.getSetter(m)  // 取出 setter
```

**返回结构**：`Memo(data)` 返回一个数组 `[getter, setter, ...hooks]`，其中 `hooks` 分为两类：

- `before`：设值**前**执行（校验器），抛错则回滚、值不变；
- `after`：设值**成功后**执行（监听器）。

设值流程：运行所有 `before` → 更新内部值 → 运行所有 `after`。任一步抛出，内部值都会回滚到旧值并向外抛出。

---

## 监听与校验

```ts
const m = Memo(0)

Memo.watch(m, v => console.log('changed to', v))                  // after
Memo.addValidator(m, v => v < 0 ? 'must >= 0' : undefined)        // before

Memo.change(m, 5)  // 打印 changed to 5
Memo.change(m, -1) // 抛 MemoError，值仍为 5
```

### Memo.watch

```ts
const cancel = Memo.watch(m, newValue => { /* ... */ })
cancel() // 取消监听
```

- 返回取消函数。
- **可以在监听器内部调用取消函数**，用于“只响应一次”。

```ts
const m = Memo(2)
let count = 0
const cancel = Memo.watch(m, () => {
  cancel()
  count += 1
})

Memo.change(m, 1) // count = 1
Memo.change(m, 2) // count 仍为 1
```

### Memo.addValidator

```ts
const remove = Memo.addValidator(m, value => {
  return value < 0 ? '必须为非负数' : undefined // 返回字符串 = 校验失败
})
```

- 校验器返回 `undefined` 视为通过，返回字符串视为失败（抛 `MemoError`，消息为 `validating failure: <字符串>`）。
- 添加时会**立即用当前值校验一次**；不通过则抛错且不会注册。
- 可叠加多个校验器，按注册顺序执行。

### Memo.forward

```ts
Memo.forward(from, to) // 立即把 from 的值同步给 to，并持续单向转发
```

- 单向：`from` 变 → `to` 变。
- 返回取消转发函数。

---

## WithValidating

基于已有 Memo 创建一个带校验的 Memo。

```ts
const base = Memo(0)
const validated = WithValidating(base, v => v < 0 ? 'must >= 0' : undefined)

validated[1](10)   // 通过，base 同步变为 10
validated[1](-1)   // 抛 MemoError，base 不变
```

**方向性（重要）**

- 通过 `validated` 设值 → 会同步到原 `base`；
- 直接改 `base` → **不会**同步回 `validated`（validated 保持自己的值）。

```ts
const base = Memo(0)
const [getBase, setBase] = base
const [getValidated, setValidated] = WithValidating(base, v => v < 0 ? 'fail' : undefined)

setValidated(10)
getBase()      // 10
getValidated() // 10

setBase(99)
getBase()      // 99
getValidated() // 10（不跟随）
```

这是有意设计：校验层只保证“经过它的写入”合法，不拦截绕过它的写入。

- `WithValidating` 会在构造时用当前值校验；不通过直接抛错。成功构造时校验器实际会调用两次（`WithValidating` 先校验一次，`Memo.addValidator` 注册时再立即校验一次）。
- 校验失败时原值不变，`validated` 的值也不变。

---

## ChangedSignal

把一个 Memo 变成“可写入并发出信号”的源。

```ts
const source = Memo(0)
const [watching, receive] = ChangedSignal(source)

const cancel = receive(v => console.log('changed', v))

watching[1](5)         // 打印 changed 5；同时 source 也变为 5
Memo.change(source, 7) // source 变为 7，但 watching 仍是 5，信号不触发
```

**语义**

- 返回 `[watchingMemo, receive]`。
- 通过 `watchingMemo` 写入：既更新 `source`，也触发信号。
- 直接改 `source`：不会反映到 `watchingMemo`，也不触发信号（单向转发 `watching → source`）。
- 在信号回调里再次写 `watchingMemo` 会因递归设值抛 `MemoError("can't setData in hooks")`；`ChangedSignal` 通过 `triggerWithFailfast` 把首个监听器错误抛回 Memo 的 after 钩子，因此 Memo 会按既有规则回滚。

> `ChangedSignal` 更适合作为可观察的写入入口，而不是监听外部对 Memo 的改动。需要监听任意改动时，应直接使用 `Memo.watch`。

---

## 细节汇总

| 行为 | 说明 |
| --- | --- |
| 值相等也会触发 | 即使新旧值相同，`after` 监听器仍会被调用 |
| 钩子顺序 | 多个 `before` / `after` 按注册顺序执行 |
| 递归设值 | 在 `before` / `after` 内再次设值会抛 `MemoError("can't setData in hooks")` |
| 失败回滚 | `before` 或 `after` 抛错时，值回滚到本次设值前的旧值 |
| 底层 API | `appendTypedFunc(memo, typedFunc)` 可手动挂载带 `type`（`'before'` / `'after'`）标记的钩子 |
| 类型标记 | getter 带 `.type === 'getter'`，setter 带 `.type === 'setter'`，便于框架识别 |
