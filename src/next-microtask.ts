/**
 * 返回一个在下一微任务 resolve 的 Promise。
 *
 * @stability stable
 */
export function nextMicrotask(): Promise<void> {
  return Promise.resolve()
}
