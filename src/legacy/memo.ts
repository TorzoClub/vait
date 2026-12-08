import { Signal } from '../signal'
import { type Brand, removeByItem } from '../internal/utils'

type FuncType = 'getter' | 'setter' | 'before' | 'after'

type Func<D, R> = (d: D) => R

type TypedFunc<
  type extends FuncType,
  D,
  R
> = { type: type } & Func<D, R>

// 注意：TypedFunc 会原地修改传入的 fn（用 Object.assign 挂上 type），
// 不会创建新函数。因此不要把它直接用在需要保留原函数身份/属性的函数上：
// 例如 Memo.forward 必须先包一层 wrapper，否则会把目标 Memo 的 setter 改标成 after。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function TypedFunc<T extends FuncType, D, R>(
  type: T,
  fn: Func<D, R>
) {
  return Object.assign(fn, { type })
}

/**
 * Memo 的 getter。
 *
 * @stability legacy
 */
export type MemoGetter<D> = TypedFunc<'getter', void, D>
/**
 * Memo 的 setter。
 *
 * @stability legacy
 */
export type MemoSetter<D> = TypedFunc<'setter', D, void>
type MemoBefore<D> = TypedFunc<'before', D, void>
type MemoAfter<D> = TypedFunc<'after', D, void>

/**
 * Memo 的底层元组结构。
 *
 * @stability legacy
 */
export type MemoLike<D> = [ MemoGetter<D>, MemoSetter<D>, ...Array<MemoBefore<D> | MemoAfter<D>> ]
/**
 * Legacy 可观察状态容器。
 *
 * @stability legacy
 */
export type Memo<D> = Brand<MemoLike<D>, 'memo'>

/**
 * Memo 校验或生命周期错误。
 *
 * @stability legacy
 */
export class MemoError extends Error { }

/**
 * 创建 Legacy Memo。
 *
 * @stability legacy
 */
export const Memo = <D>(data: D): Memo<D> => {
  let is_running = false
  const setter = TypedFunc('setter', (new_data: D) => {
    if (is_running) {
      throw new MemoError('can\'t setData in hooks')
    } else {
      is_running = true
    }

    const source_data = data

    try {
      const after_fns: MemoAfter<D>[] = []

      if (arr.length !== 2) {
        for (let i = 0; i < arr.length; ++i) {
          const fn = arr[i]
          if (fn.type === 'before') {
            fn(new_data)
          } else if (fn.type === 'after') {
            after_fns.push(fn)
          }
        }
      }

      data = new_data

      for (let i = 0; i < after_fns.length; ++i) {
        after_fns[i](new_data)
      }
    } catch (err) {
      data = source_data
      throw err
    } finally {
      is_running = false
    }
  })

  const arr = [
    TypedFunc('getter', () => data),
    setter,
  ] as Memo<D>

  return arr
}
Memo.getGetter = <D>(m: MemoLike<D>) => m[0]
Memo.getSetter = <D>(m: MemoLike<D>) => m[1]
Memo.value = <D>(m: MemoLike<D>) => Memo.getGetter(m)()
Memo.change = <D>(m: MemoLike<D>, value: D) => Memo.getSetter(m)(value)

function overwriteMemo<D>(memo: Memo<D>, new_memo: MemoLike<D>) {
  memo.splice(0, memo.length)
  for (const fn of new_memo) {
    memo.push( fn )
  }
}

function initValidator<D>(validator: (i: D) => void | string) {
  return (val: D) => {
    const res = validator(val)
    if (res !== undefined) {
      throw new MemoError(`validating failure: ${res}`)
    }
  }
}

/**
 * 向 Memo 追加 before / after 钩子。
 *
 * @stability legacy
 */
export function appendTypedFunc<D>(
  memo: Memo<D>,
  typedFunc: MemoBefore<D> | MemoAfter<D>,
) {
  const removeTypedFunc = () => overwriteMemo(memo, removeByItem(memo, typedFunc) as Memo<D>)
  memo.push(typedFunc)
  return removeTypedFunc
}

Memo.addValidator = <D>(memo: Memo<D>, validator: (i: D) => void | string) => {
  const validatingFn = TypedFunc('before', initValidator(validator))
  const removeValidator = appendTypedFunc(memo, validatingFn)

  try {
    validatingFn(Memo.value(memo))
  } catch (err) {
    removeValidator()
    throw err
  }

  return removeValidator
}

Memo.watch = <D>(memo: Memo<D>, changedCallback: (i: D) => void) => {
  return appendTypedFunc(memo, TypedFunc('after', changedCallback))
}

Memo.forward = <D>(from: Memo<D>, to: MemoLike<D>) => {
  Memo.change(to, Memo.value(from))
  // 不能直接把目标 setter 传给 Memo.watch：TypedFunc 会原地把它标成 after。
  // 这里包一层 wrapper，避免污染 to[1] 的 type。
  const cancelForward = Memo.watch(from, value => Memo.getSetter(to)(value))
  return cancelForward
}

/**
 * 为 Memo 附加校验能力。
 *
 * @stability legacy
 */
export const WithValidating = <D>(
  memo: MemoLike<D>,
  validator: (i: D) => void | string
) => {
  const validate = initValidator(validator)

  validate( Memo.value(memo) )

  const new_memo = Memo<D>(Memo.value(memo))
  Memo.addValidator(new_memo, validate)
  Memo.forward(new_memo, memo)

  return new_memo
}

/**
 * 把 Memo 变更转发為 Signal。
 *
 * @stability legacy
 */
export const ChangedSignal = <D>(
  observer_memo: MemoLike<D>
) => {
  const changed_signal = Signal<D>()

  const watchingMemo = Memo<D>( Memo.value(observer_memo) )
  Memo.forward(watchingMemo, observer_memo)
  Memo.watch(watchingMemo, value => {
    const result = changed_signal.triggerWithFailfast(value)
    if (result.scene === 'has_error') {
      throw result.errors[0]
    }
  })

  return [watchingMemo, changed_signal.receive] as const
}
