import {
  Conveyor,
  type ConveyorInstance,
  type ConveyorSendResult,
  type RetireSignal,
} from "../conveyor"
import { Signal } from "../signal"

export function Traffic<Payload, R, Return = void>(
  router: (payload: Payload) => Generator<
    ConveyorInstance<Payload, R>,
    Return,
    ConveyorSendResult<R, never>
  >
): ConveyorInstance<Payload, Return> {
  return Conveyor<Payload, Return>(async (payload, { retire_signal }) => {
    const gen = router(payload)

    let step = gen.next()

    while (!step.done) {
      const child = step.value
      const result = await sendToChild(child, payload, retire_signal)
      step = gen.next(result)
    }

    return step.value
  })
}

async function sendToChild<Payload, R>(
  child: ConveyorInstance<Payload, R>,
  payload: Payload,
  retire_signal: RetireSignal<'default'>
): Promise<ConveyorSendResult<R, never>> {
  const sent = child.send(payload)

  const cancelWatcher = Signal.once(retire_signal, () => {
    child.retireOne(sent.handle)
  })

  try {
    return await sent.getResult()
  } finally {
    cancelWatcher()
  }
}

const road_a = Conveyor(async (payload: 'asd' | 'abc') => {
  // ...
})

const road_b = Conveyor(async (payload: 'asd' | 'abc') => {
  // ...
})

const tra = Traffic<'asd' | 'abc', void>(function *(payload: 'asd' | 'abc') {
  if (payload === 'asd') {
    const result = yield road_a
    // result: ConveyorSendResult<void, never>
    if (result.scene === 'done') {
      // 子任务成功
    }
  } else {
    const result = yield road_b
    result.scene
  }
})

// 外层默认 capacity 是 1，如果希望路由本身并发，需要调高
tra.setCapacity(Infinity)

tra.send('asd').getResult().then(result => {
  if (result.scene === 'done') {
    // result.return_value 是 generator 的返回值（这里默认 void）
  }
})
