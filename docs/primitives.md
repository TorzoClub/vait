# 基础异步原语（Stable）

```ts
import {
  OuterPromise,
  Wait, WaitingRejected,
  nextMicrotask,
  Timer,
  timeout,
} from 'vait'
```

---

## OuterPromise

把 Promise 的 `resolve` / `reject` 暴露到外部，适合做回调桥接。

```ts
const [resolve, reject, promise] = OuterPromise<number>()

resolve(42)
await promise // 42
```

不传类型参数时类型为 `void`：

```ts
const [ok, fail, p] = OuterPromise()
fail(new Error('nope'))
await p.catch(e => console.log(e.message)) // nope
```

**API**

| 项 | 说明 |
| --- | --- |
| 返回 | `readonly [resolve, reject, promise]` |
| 泛型 | `OuterPromise<T>()`；默认 `T = void` |

---

## Wait

`OuterPromise` 的语义化封装：`Wait()` 返回 `[waiting, go, cancel]`。

```ts
const [waiting, go, cancel] = Wait<string>()

setTimeout(() => go('done'), 1000)
console.log(await waiting) // 1 秒后输出 done
```

**API**

| 项 | 说明 |
| --- | --- |
| `waiting` | `Promise<T>`，等待被完成 |
| `go(value)` | 完成 `waiting`；**只生效一次**，后续调用被忽略 |
| `cancel(cause?)` | 让 `waiting` 以 `WaitingRejected` 拒绝，`cause` 即传入参数 |

```ts
const [waiting, go, cancel] = Wait()
cancel(new Error('user aborted'))

try {
  await waiting
} catch (err) {
  err instanceof WaitingRejected // true
  err.cause                      // Error: user aborted
}
```

**细节**

- Promise 状态不可逆：`go` 之后再 `cancel`、或 `cancel` 之后再 `go` 都不会改变结果。
- 无参 `go()` 对应 `T = void`；需要携带值用 `Wait<T>()`。
- `cancel` 之后再次调用也是安全的（Promise 已定型）。

---

## nextMicrotask

返回一个已 resolve 的 Promise，用于把后续逻辑推迟到微任务队列。

```ts
await nextMicrotask()
```

**细节**

- 实现就是 `Promise.resolve()`，等价于 `await Promise.resolve()`。
- 它是**微任务**，不等价于 `setImmediate` / `setTimeout(fn, 0)`（宏任务）。
- 队列内部用它保证“投递任务后不立即同步执行”。
- 旧名称 `nextTick` 已移至 `src/deprecated/next-tick.ts`，不再从包入口导出；需要迁移旧代码时改用 `nextMicrotask`，二者实现一致。

---

## Timer

`Timer(clock, onTimeout)` 是一个有状态的单次定时器：

```ts
const timer = Timer(Date.now, () => console.log('timeout'))
timer.reset(1000)
timer.countdown()
timer.elapsedTime()
timer.cancel()
```

完整的 API、状态、校验规则与示例见 [定时器](./timer.md)。

---

## timeout

```ts
await timeout(1000) // 1 秒后 resolve
```

**API**

| 函数 | 说明 |
| --- | --- |
| `timeout(ms)` | 返回 `Promise<void>`，`ms` 后 resolve |

`timeout` 只适合**简单的一次性延时**：

- 不能取消、不能查询剩余时间、不能修改时长；
- 内部直接使用 `setTimeout`，不做额外校验；
- 不需要复杂控制时，它比 `Timer` 更直接。

需要取消、查询进度、动态调整或重复计时时，请使用 [`Timer`](./timer.md)；Conveyor 的超时写法见 [Conveyor 超时写法](./conveyor-about-timeout.md)。

---

## 组合示例：等待外部事件

```ts
import { Wait } from 'vait'

const [waiting, done, cancel] = Wait<string>()

// socket 为外部对象占位
socket.on('message', done)
socket.on('close', () => cancel(new Error('socket closed')))

const message = await waiting
```
