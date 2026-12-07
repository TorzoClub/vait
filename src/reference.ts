export type Reference<V> = Readonly<{
  get(): V
  mutate(v: V): void
}>

export function Reference<V>(current: V): Reference<V> {
  return {
    get: () => current,
    mutate(new_val) { current = new_val }
  }
}

Reference.tuple = <V>(init_value: V) => {
  const ref = Reference(init_value)
  return [ref.get, ref.mutate, ref] as const
}
