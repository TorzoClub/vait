import { nextMicrotask } from '../next-microtask'
import { Concurrent } from './concurrent'

function deferred() {
  let resolve!: (value: void | PromiseLike<void>) => void
  const promise = new Promise<void>(res => {
    resolve = res
  })
  return { promise, resolve }
}

test('Concurrent limits active tasks and supports setMaxConcurrent', async () => {
  const gate = deferred()
  let active = 0
  let max_active = 0

  const concurrent = Concurrent(2)
  const tasks = Array.from({ length: 4 }, (_, i) => (
    concurrent(async () => {
      active += 1
      max_active = Math.max(max_active, active)
      await gate.promise
      active -= 1
      return i
    })
  ))

  await nextMicrotask()
  expect(active).toBe(2)
  expect(max_active).toBe(2)

  gate.resolve(undefined)
  expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3])
  expect(max_active).toBe(2)

  concurrent.setMaxConcurrent(1)
})
