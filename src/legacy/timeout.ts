import { OuterPromise } from '../outer-promise'

/**
 * Legacy 简单延时；新代码请使用 `Timer.wait`。
 *
 * @stability legacy
 */
export function timeout(ms: number): Promise<void> {
  const [resolve, , waiting] = OuterPromise<void>()
  setTimeout(resolve, ms)
  return waiting
}
