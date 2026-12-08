/**
 * 最小可变引用：只提供读取与替换。
 *
 * @stability stable
 */
export type Reference<V> = Readonly<{
  get(): V
  mutate(v: V): void
}>

/**
 * 创建一个 Reference。
 *
 * @stability stable
 */
export function Reference<V>(current: V): Reference<V> {
  return {
    get: () => current,
    mutate(new_val) { current = new_val }
  }
}

export namespace Reference {
  /**
   * 返回 `[get, mutate, ref]` 三元组。
   *
   * @stability stable
   */
  export function tuple<V>(init_value: V) {
    const ref = Reference(init_value)
    return [ref.get, ref.mutate, ref] as const
  }
}
