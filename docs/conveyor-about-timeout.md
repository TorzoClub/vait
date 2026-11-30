# Conveyor 超时写法（Stable）

`Conveyor` 本身不内置 timeout，超时通过 [`Timer`](./timer.md) 与 `retireOne` 组合实现。

```ts
import { Conveyor, Timer } from 'vait'
```

---

## send 级总超时

从 `send` 开始计算总超时，不区分 waiting / processing：

```ts
const sent = con.send(payload)

const timer = Timer(Date.now, () => {
  con.retireOne(sent.handle, { cause: 'timeout' })
})
timer.reset(5_000)

sent.getResult().then(
  () => timer.cancel(),
  () => timer.cancel(),
)
```

- `Timer` 在 `reset(ms)` 后才开始计时；
- 任务以任何结果结算后取消 timer；
- 超时后 `retireOne` 会把任务结算为 `retired/in_waiting` 或 `retired/in_processing`；
- 如果任务已经结算，`retireOne` 返回 `not_found`，没有副作用。

---

## processing 级超时

如果 waiting 阶段不算超时，需要把计时放到 processor 内：

```ts
import type { ConveyorInstance } from 'vait'

let con!: ConveyorInstance<number, string, 'timeout'>

con = Conveyor(async (payload, { handle }) => {
  const timer = Timer(Date.now, () => {
    con.retireOne(handle, { cause: 'timeout' })
  })
  timer.reset(5_000)

  con.getResultByHandle(handle).then(
    () => timer.cancel(),
    () => timer.cancel(),
  )

  try {
    return await doWork(payload)
  } finally {
    timer.cancel()
  }
})
```

- timer 从 processor 开始执行时启动；
- `getResultByHandle` 的监听用于外部 retire 时取消 timer；
- `finally` 保证 processor 正常结束 / 抛错时取消；
- 如果不需要外部 retire 联动，可以省略 `getResultByHandle`，只保留 `finally`。

> `con` 在 processor 内部被引用，因此需要先声明类型再赋值，避免 TypeScript 对自引用推断成 `any`。

---

## 超时的结果

超时没有独立的 `scene: 'timeout'`，它仍然表现为 retire：

```ts
{
  scene: 'retired/in_waiting' | 'retired/in_processing',
  cause: 'timeout'
}
```

cause 完全由调用方决定。需要分类时使用自己的常量：

```ts
const MY_TIMEOUT = 'my-timeout'
```

---

## 与 Memory / 动态时间

如果超时时间需要运行中调整，可以直接使用 `Memory<number>`：

```ts
const time = Memory(5_000)

const timer = Timer(Date.now, () => {
  con.retireOne(sent.handle, { cause: 'timeout' })
})

time.watch(ms => {
  if (ms === -1) {
    timer.cancel()
  } else {
    timer.reset(ms)
  }
})
```

注意：

- `Memory` 更新非法值时的行为和 `Timer` 校验需要调用方自己协调；
- `Timer` 取消后可以再次 `reset`，但触发过的 Timer 不能复用；
- 任务结算后仍然要主动 `timer.cancel()`。

---

## 相关

- [`Conveyor`](./conveyor.md)
- [`Timer`](./timer.md)
- [`Memory`](./memory.md)
