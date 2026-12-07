# 信号：Signal（Stable）

`Signal` 是极简的发布 / 订阅：注册回调，触发时**按注册顺序同步执行**，并把监听器错误作为结果返回，而不是让单个监听器阻断其他订阅者。

```ts
import { Signal } from 'vait'

const sig = Signal<number>()

const cancel = sig.receive(n => console.log('received', n))
const result = sig.trigger(9) // 同步打印 received 9
// result: { scene: 'done' }

cancel()
sig.trigger(1) // 已取消，不再触发
```

## API

```ts
type TriggerResult =
  | { scene: 'done' }
  | { scene: 'has_error', errors: unknown[] }

type SignalErrorScene =
  | 'reentrancy'
  | 'duplicate_handler'

class SignalError extends Error {
  name: 'SignalError'
  scene: SignalErrorScene

  constructor(opts: {
    scene: SignalErrorScene
    message: string
    cause?: unknown
  })
}

type Signal<P = void> = Readonly<{
  trigger: [P] extends [void]
    ? () => TriggerResult
    : (payload: P) => TriggerResult
  triggerWithFailfast: [P] extends [void]
    ? () => TriggerResult
    : (payload: P) => TriggerResult
  receive(fn: (payload: P) => void): () => void
  cancelReceive(fn: (payload: P) => void): void
  isEmpty(): boolean
}>
```

| 成员 | 说明 |
| --- | --- |
| `receive(fn)` | 注册监听，返回取消函数；同一函数重复注册抛 `SignalError`，`scene = 'duplicate_handler'` |
| `cancelReceive(fn)` | 按函数引用移除监听 |
| `trigger(payload)` | 执行全部监听器，收集错误并返回结果 |
| `triggerWithFailfast(payload)` | 遇到第一个错误即停止，后续监听器不再执行 |
| `isEmpty()` | 是否没有任何监听器 |
| `Signal.once(sig, fn)` | 只监听下一次触发（静态方法） |
| `Signal.wait(sig)` | 返回在下次触发时 resolve 的 Promise（静态方法） |

- `Signal()` 无 payload，`Signal<P>()` 有 payload；`trigger` 的签名随类型变化。
- 触发是**同步**的：`trigger` 返回时所有（或 failfast 下直到出错的）监听器都已执行完毕。
- `trigger` 本身**不打印警告、不抛出监听器错误**；调用方根据 `TriggerResult` 决定如何处理，例如 [`Memory`](./memory.md) 会通过 `console.warn` 输出错误。

## 重复注册保护

同一个函数只能向同一个 `Signal` 注册一次：

```ts
import { Signal, SignalError } from 'vait'

const sig = Signal()
const handler = () => {}
sig.receive(handler)

try {
  sig.receive(handler) // 抛 SignalError
} catch (err) {
  if (err instanceof SignalError) {
    console.log(err.name)  // SignalError
    console.log(err.scene) // duplicate_handler
  }
}

sig.cancelReceive(handler) // 取消后可以重新注册
```

重复注册会同步抛错，且不会新增监听器。

## 错误处理

```ts
const sig = Signal()
sig.receive(() => { throw new Error('handler boom') })
sig.receive(() => console.log('still runs'))

const result = sig.trigger()
// result: { scene: 'has_error', errors: [Error('handler boom')] }
// 控制台仍会打印 still runs
```

- `trigger` 永远继续执行后续监听器；所有错误按发生顺序放进 `errors`。
- `triggerWithFailfast` 遇到第一个错误就返回 `{ scene: 'has_error', errors: [error] }`，后续监听器不会执行。
- 没有错误时两者都返回 `{ scene: 'done' }`。
- 监听器错误不被包装：监听器抛出的原始值直接进入 `errors`。`SignalError` 只用于 Signal 使用错误（重入、重复注册），不会包装监听器错误。

## 重入保护

同一个 `Signal` 在监听器执行期间再次触发（`trigger` 或 `triggerWithFailfast`）会被拦截，并抛 `SignalError`，`scene = 'reentrancy'`：

```ts
import { Signal, SignalError } from 'vait'

const sig = Signal()
sig.receive(() => {
  sig.trigger() // 抛 SignalError(scene: 'reentrancy')
})

const result = sig.trigger()
if (result.scene === 'has_error') {
  const error = result.errors[0]
  if (error instanceof SignalError) {
    console.log(error.scene) // 'reentrancy'
  }
}
```

- `trigger` 与 `triggerWithFailfast` 共享同一个重入状态，不能在 handler 内嵌套触发同一个 Signal。
- 内层调用抛出的 `SignalError` 会被外层触发当作 handler 错误收集，因此不会无限递归；在 `triggerWithFailfast` 下会立即停止后续监听器。
- 重入保护是**同步**的；handler 结束后（例如异步回调中）再触发是允许的。

## Signal.once

只响应下一次触发。

```ts
const sig = Signal<number>()
Signal.once(sig, n => console.log('only once', n))

sig.trigger(1) // only once 1
sig.trigger(2) // 不再触发
```

## Signal.wait

返回一个在信号下次触发时 resolve 的 Promise。

```ts
const sig = Signal<string>()
const p = Signal.wait(sig)

sig.trigger('hi')
console.log(await p) // hi
```

**细节**

- `Signal.wait` 只等下一次触发；如果信号在调用前已经触发过，它不会补触发。
- 与 `Wait` 的区别：`Wait` 需要生产方显式调用 `go()`，而 `Signal.wait` 直接绑定到信号。

## 典型用法：等待“就绪”事件

```ts
import { Signal } from 'vait'

const ready = Signal<void>()
// 生产者：ready.trigger()
// 消费者：
await Signal.wait(ready)
```

## 大量监听器

`Signal` 的监听器存放在数组中，按注册顺序执行；测试覆盖了 10000 个监听器及 10000 个错误监听器的场景。移除监听是 `filter` 生成新数组，不会影响正在进行的本次触发快照。
