# 定时器：Timer（Stable）

```ts
import { Timer } from 'vait'
```

`Timer` 是一个有状态的单次定时器：通过 `reset(ms)` 开始计时，`cancel()` 终止，`countdown()` / `elapsedTime()` 查询进度。

> 只需要简单延时，用 [`timeout(ms)`](./primitives.md#timeout)；需要取消、查询进度、动态调整或 Conveyor 超时控制时，使用 `Timer`。

```ts
const timer = Timer(Date.now, function onTimeout() {
  console.log('timeout')
})

timer.reset(1000) // 1000ms 后触发 onTimeout
```

---

## API

```ts
export type Timer = Readonly<{
  reset(ms: number): void
  cancel(): void
  countdown(): number
  elapsedTime(): number
}>

export function Timer(
  clock: () => number,
  onTimeout: () => void,
): Timer
```

| 成员 | 说明 |
| --- | --- |
| `reset(ms)` | 开始或重新设定计时；校验 `ms` 为非负安全整数 |
| `cancel()` | 取消计时并固定 `countdown` / `elapsedTime`；之后可以再次 `reset` 重新开始 |
| `countdown()` | 距离触发还剩多少时间 |
| `elapsedTime()` | 从最近一次开始计时经过的时间 |

`clock` 是时间源，通常传 `Date.now`；测试可以注入假时钟。内部定时器仍使用 `setTimeout`。

---

## 状态

| 状态 | 含义 | `countdown()` | `elapsedTime()` |
| --- | --- | --- | --- |
| `idle` | 还没有调用 `reset` | `Infinity` | `0` |
| `running` | 正在计时 | 剩余时间 | 已流逝时间 |
| `canceled` | 调用了 `cancel` | 固定值 | 固定值 |
| `fired` | `onTimeout` 已触发 | `0` | 固定值 |

### reset

- 第一次调用：记录起点，按 `ms` 挂 `setTimeout`，进入 `running`。
- 再次调用（`running`）：**保留原起点**，只改总时长；`countdown = ms - 已流逝时间`。
  - 剩余 `> 0`：重挂定时器；
  - 剩余 `<= 0`：立即触发 `onTimeout`；
  - `ms === 0`：重挂 0ms 定时器。
- `canceled` 状态再调用：从这次 `reset` 的时刻重新开始计时；
- `fired` 状态再调用：抛 `Error`。
- 校验：`Number.isSafeInteger(ms)` 且 `ms >= 0`。非安全整数（小数、`NaN`、`Infinity`、超出安全整数范围）抛 `TypeError`；安全整数中小于 `0` 的值抛 `RangeError`。

### cancel

- 清掉内部定时器，进入 `canceled`。
- 固定 `countdown` 与 `elapsedTime`：
  - 如果取消前是 `idle`，`countdown` 固定为 `Infinity`，`elapsedTime` 固定为 `0`；
  - 如果取消前是 `running`，固定为取消时刻的剩余时间与已流逝时间。
- 重复调用 `cancel` 是安全的。
- `cancel` 后仍然可以通过 `reset(ms)` 重新开始；重新开始后，`elapsedTime` 从 0、`countdown` 从新的总时长计算。

### 超时

`onTimeout` 只触发一次。触发时：

- 进入 `fired`；
- `countdown()` 变为 `0`；
- `elapsedTime()` 固定在触发时刻；
- 之后再调用 `reset` 抛错。

---

## 示例

```ts
const timer = Timer(Date.now, () => {
  console.log('超时')
})

console.log(timer.countdown())    // Infinity
console.log(timer.elapsedTime())  // 0

timer.reset(5000)

setTimeout(() => {
  console.log(timer.countdown())   // 约 3000
  console.log(timer.elapsedTime()) // 约 2000
  timer.reset(8000)                  // 保留原起点，总时长改为 8000ms
  timer.cancel()                   // 取消后固定；此后可以 reset 重新开始
}, 2000)
```

---

## 与 Conveyor 的关系

`Conveyor` 不再内置 waiting / processing timeout，因此不会创建 Timer。需要超时时，用 `Timer` 与 `retireOne` 组合（完整写法见 [Conveyor 超时写法](./conveyor-about-timeout.md)）：

```ts
const sent = con.send(payload)
const timer = Timer(Date.now, () => con.retireOne(sent.handle))
timer.reset(5_000)

const result = await sent.getResult()
timer.cancel()
```

任务结束后记得 `cancel()`；Conveyor 不会替调用方清理这个 Timer。返回结果中的 cause 由 `retireOne` 的参数决定。
