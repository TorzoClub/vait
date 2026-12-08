import { Queue, runTask } from './queue'

/**
 * 创建 Legacy 串行执行器。
 *
 * @stability legacy
 */
export const Sequence = (
  q = Queue()
) => (
  <R>(taskFunc: () => Promise<R>): Promise<R> => runTask(q, taskFunc)
)
