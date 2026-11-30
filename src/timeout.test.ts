import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { timeout } from './timeout'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('timeout 在指定时间后 resolve', async () => {
  let done = false
  const waiting = timeout(100).then(() => {
    done = true
  })

  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(99)
  expect(done).toBe(false)

  await vi.advanceTimersByTimeAsync(1)
  await waiting
  expect(done).toBe(true)
})

test('timeout 返回 Promise<void>', async () => {
  const waiting = timeout(10)
  await vi.advanceTimersByTimeAsync(10)
  await expect(waiting).resolves.toBeUndefined()
})
