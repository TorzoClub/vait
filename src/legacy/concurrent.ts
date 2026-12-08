import { Queue } from './queue'
import { Sequence } from './sequence'

/**
 * 创建固定并发上限的 Legacy 串行执行器。
 *
 * @stability legacy
 */
export function Concurrent(init_max_concurrent: number) {
  const q = Queue()
  q.setMaxConcurrent(init_max_concurrent)
  const sq = Sequence(q)
  return Object.assign(sq, {
    setMaxConcurrent: q.setMaxConcurrent
  })
}
