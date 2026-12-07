import { OuterPromise } from '../outer-promise'

export function timeout(ms: number): Promise<void> {
  const [resolve, , waiting] = OuterPromise<void>()
  setTimeout(resolve, ms)
  return waiting
}
