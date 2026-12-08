import {
  type ConveyorInstance,
  type RetireCauseOf,
} from './conveyor'
import { D_CONVEYOR_RETIRE_CAUSE } from './internal/defaults'

// destroy 的组合替代：先暂停，再 retire 所有 waiting / processing 任务。
// 它不会让 Conveyor 进入不可发送状态；调用方需要自行丢弃引用。
/**
 * 暂停 Conveyor 并 retire 当前 waiting / processing 任务。
 *
 * @stability stable
 */
export function cleanupConveyor<
  Payload,
  ProcessorReturn,
  C extends string = never,
>(
  con: ConveyorInstance<Payload, ProcessorReturn, C>,
  cause: RetireCauseOf<C> = D_CONVEYOR_RETIRE_CAUSE,
): void {
  con.setCapacity(0)

  for (const task of con.getBacklogs()) {
    con.retireOne(task.handle, { cause })
  }
  for (const task of con.getProcessing()) {
    con.retireOne(task.handle, { cause })
  }
}
