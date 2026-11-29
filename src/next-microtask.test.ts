import { nextMicrotask } from './next-microtask'

test('nextMicrotask 推迟到微任务', async () => {
  let value: number | undefined = undefined

  const promise = nextMicrotask().then(() => {
    value = 100
  })
  expect(value).toBe(undefined)

  await promise

  expect(value).toBe(100)
})
