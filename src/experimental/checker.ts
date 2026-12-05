// 实验性校验器原型：Checker / Checker.run / Checker.toValidator。
// 不属于稳定 API，不从包入口导出。

export type CheckResult = readonly [ok: boolean, message: string]

const $_IsChecker = Symbol('$_IsChecker')

export type Checker<T = unknown> = (
  (value: T) => CheckResult
) & {
  readonly [$_IsChecker]: true
  /** 仅返回是否通过，不产生消息；可作为类型收窄谓词。 */
  is(value: unknown): value is T
  /** 覆盖失败消息；成功消息仍使用具体检查结果。 */
  desc(description: string): Checker<T>
}

export type CompareOperator = '=' | '!=' | '<' | '<=' | '>' | '>='

// 自定义 Checker 必须显式提供具体类型，避免推导成 unknown。
type CheckerValue =
  | string
  | number
  | boolean
  | bigint
  | symbol
  | object
  | null
  | undefined
  | void

// 未显式传入 T 时会推导成 CheckerValue；此时禁用 .is()，避免误收窄。
type CustomChecker<T extends CheckerValue> = Checker<T> & (
  CheckerValue extends T ? { readonly is: never } : unknown
)

export class CheckerError extends Error {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = 'CheckerError'
  }
}

function pass(message: string): CheckResult {
  return [true, message]
}

function fail(message: string): CheckResult {
  return [false, message]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function formatValue(value: unknown, seen = new WeakSet<object>()): string {
  if (typeof value === 'string') {
    return JSON.stringify(value)
  } else if (typeof value === 'function') {
    return value.name ? `[Function ${value.name}]` : '[Function]'
  } else if (typeof value === 'bigint') {
    return `${value}n`
  } else if (typeof value === 'symbol') {
    return value.toString()
  } else if (value === undefined) {
    return 'undefined'
  } else if (value === null) {
    return 'null'
  } else if (typeof value !== 'object') {
    return String(value)
  } else if (seen.has(value)) {
    return '[Circular]'
  }

  seen.add(value)
  let text: string

  if (Array.isArray(value)) {
    text = `[${value.map(item => formatValue(item, seen)).join(', ')}]`
  } else if (isPlainObject(value)) {
    text = `{ ${Object.entries(value)
      .map(([key, item]) => `${key}: ${formatValue(item, seen)}`)
      .join(', ')} }`
  } else {
    text = Object.prototype.toString.call(value)
  }

  seen.delete(value)
  return text
}

function isStrictEqual(
  actual: unknown,
  expected: unknown,
  seen = new WeakMap<object, WeakSet<object>>(),
): boolean {
  if (Object.is(actual, expected)) {
    return true
  }
  if (
    actual === null ||
    expected === null ||
    typeof actual !== 'object' ||
    typeof expected !== 'object'
  ) {
    return false
  }

  const actual_is_array = Array.isArray(actual)
  if (actual_is_array !== Array.isArray(expected)) {
    return false
  }

  if (!actual_is_array) {
    if (!isPlainObject(actual) || !isPlainObject(expected)) {
      return false
    }
    if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) {
      return false
    }
  }

  let seen_expected = seen.get(actual)
  if (seen_expected?.has(expected)) {
    return true
  }
  if (seen_expected === undefined) {
    seen_expected = new WeakSet<object>()
    seen.set(actual, seen_expected)
  }
  seen_expected.add(expected)

  if (actual_is_array) {
    const actual_items = actual as readonly unknown[]
    const expected_items = expected as readonly unknown[]
    if (actual_items.length !== expected_items.length) {
      return false
    }
    for (let index = 0; index < actual_items.length; index += 1) {
      if (!isStrictEqual(actual_items[index], expected_items[index], seen)) {
        return false
      }
    }
    return true
  }

  const actual_object = actual as Record<string, unknown>
  const expected_object = expected as Record<string, unknown>
  const actual_keys = Object.keys(actual_object)
  const expected_keys = Object.keys(expected_object)

  if (actual_keys.length !== expected_keys.length) {
    return false
  }
  for (const key of expected_keys) {
    if (!Object.prototype.hasOwnProperty.call(actual_object, key)) {
      return false
    }
    if (!isStrictEqual(actual_object[key], expected_object[key], seen)) {
      return false
    }
  }
  return true
}

function compare(
  actual: unknown,
  expected: unknown,
  operator: CompareOperator,
): boolean {
  switch (operator) {
    case '=':
      return isStrictEqual(actual, expected)
    case '!=':
      return !isStrictEqual(actual, expected)
    case '<':
      return (actual as number) < (expected as number)
    case '<=':
      return (actual as number) <= (expected as number)
    case '>':
      return (actual as number) > (expected as number)
    case '>=':
      return (actual as number) >= (expected as number)
    default:
      throw new CheckerError(`unknown compare operator: ${String(operator)}`)
  }
}

function compareMessage(
  operator: CompareOperator,
  expected: unknown,
  ok: boolean,
): string {
  const value = formatValue(expected)

  switch (operator) {
    case '=':
      return ok ? `is equal ${value}` : `is not ${value}`
    case '!=':
      return ok ? `is not equal ${value}` : `is equal ${value}`
    case '<':
      return ok ? `is less than ${value}` : `is not less than ${value}`
    case '<=':
      return ok ? `is less than or equal ${value}` : `is not less than or equal ${value}`
    case '>':
      return ok ? `is greater than ${value}` : `is not greater than ${value}`
    case '>=':
      return ok ? `is greater than or equal ${value}` : `is not greater than or equal ${value}`
    default:
      throw new CheckerError(`unknown compare operator: ${String(operator)}`)
  }
}

function makeChecker<T>(
  run: (value: T) => CheckResult,
  description?: string,
): Checker<T> {
  const checker = ((value: T) => {
    const result = run(value)
    if (!result[0] && description !== undefined) {
      return fail(description)
    }
    return result
  }) as Checker<T>

  return Object.assign(checker, {
    [$_IsChecker]: true as const,
    is(value: unknown): value is T {
      return run(value as T)[0]
    },
    desc(next_description: string) {
      return makeChecker(run, next_description)
    },
  }) as Checker<T>
}

function makeCompareChecker<T>(
  operator: CompareOperator,
  expected: T,
): Checker<T> {
  return makeChecker(value => {
    const ok = compare(value, expected, operator)
    return ok
      ? pass(compareMessage(operator, expected, true))
      : fail(compareMessage(operator, expected, false))
  })
}

function makeObjectPropertyChecker(
  schema: Record<string, unknown>,
): Checker<Record<string, unknown>> {
  if (!isPlainObject(schema)) {
    throw new CheckerError('object_property schema must be a plain object')
  }
  const entries = Object.entries(schema)

  return makeChecker(value => {
    if (!isPlainObject(value)) {
      return fail('is not object')
    }

    for (const [key, expected] of entries) {
      const actual = value[key]

      if (isChecker(expected)) {
        const [ok, message] = expected(actual)
        if (!ok) {
          return fail(`${key} ${message}`)
        }
      } else if (!isStrictEqual(actual, expected)) {
        return fail(`${key} is not ${formatValue(expected)}`)
      }
    }

    return pass('is object')
  })
}

function makeArrayItemChecker<T>(item_checker: Checker<T>): Checker<readonly T[]> {
  if (!isChecker(item_checker)) {
    throw new CheckerError('array_item requires a Checker')
  }

  return makeChecker(value => {
    if (!Array.isArray(value)) {
      return fail('is not array')
    }

    for (let index = 0; index < value.length; index += 1) {
      const [ok, message] = item_checker(value[index] as T)
      if (!ok) {
        return fail(`[${index}] ${message}`)
      }
    }

    return pass('is array')
  })
}

function makeCustomChecker<T>(
  message: string,
  predicate: (value: T) => boolean,
): Checker<T> {
  return makeChecker(value => (
    predicate(value) ? pass('is valid') : fail(message)
  ))
}

function isChecker(value: unknown): value is Checker {
  return typeof value === 'function' && (
    (value as { [$_IsChecker]?: unknown })[$_IsChecker] === true
  )
}

function makeCheckerFromArgs(
  operator: unknown,
  expected: unknown,
): Checker<never> {
  if (operator === 'object_property') {
    if (!isPlainObject(expected)) {
      throw new CheckerError('object_property schema must be a plain object')
    }
    return makeObjectPropertyChecker(expected) as unknown as Checker<never>
  }
  if (operator === 'array_item') {
    if (!isChecker(expected)) {
      throw new CheckerError('array_item requires a Checker')
    }
    return makeArrayItemChecker(expected) as unknown as Checker<never>
  }
  if (typeof expected === 'function') {
    return makeCustomChecker(
      String(operator),
      expected as (value: unknown) => boolean,
    ) as unknown as Checker<never>
  }
  if (
    operator === '=' || operator === '!=' ||
    operator === '<' || operator === '<=' ||
    operator === '>' || operator === '>='
  ) {
    return makeCompareChecker(operator, expected) as unknown as Checker<never>
  }

  throw new CheckerError(`unknown checker operator: ${String(operator)}`)
}

export type CheckerFactory = {
  <T>(operator: '=', expected: T): Checker<T>
  <T>(operator: '!=', expected: T): Checker<T>
  <T>(operator: '<' | '<=' | '>' | '>=', expected: T): Checker<T>
  (
    operator: 'object_property',
    schema: Record<string, unknown>,
  ): Checker<Record<string, unknown>>
  <T>(operator: 'array_item', item_checker: Checker<T>): Checker<readonly T[]>
  <T extends CheckerValue>(
    message: string,
    predicate: (value: NoInfer<T>) => boolean,
  ): CustomChecker<T>
  combine<T>(...checkers: readonly Checker<T>[]): Checker<T>
  run<T>(checker: Checker<T>, value: T): CheckResult
  toValidator<T>(checker: Checker<T>): (value: T) => T
  isChecker(value: unknown): value is Checker
}

function combine<T>(...checkers: readonly Checker<T>[]): Checker<T> {
  for (const checker of checkers) {
    if (!isChecker(checker)) {
      throw new CheckerError('Checker.combine requires Checker instances')
    }
  }

  return makeChecker(value => {
    for (const checker of checkers) {
      const result = checker(value)
      if (!result[0]) {
        return result
      }
    }
    return pass('is all valid')
  })
}

function run<T>(checker: Checker<T>, value: T): CheckResult {
  return checker(value)
}

function toValidator<T>(checker: Checker<T>): (value: T) => T {
  return (value) => {
    const [ok, message] = checker(value)
    if (!ok) {
      throw new CheckerError(message)
    }
    return value
  }
}

export const Checker: CheckerFactory = Object.assign(
  (operator: unknown, expected?: unknown) => makeCheckerFromArgs(operator, expected),
  { combine, run, toValidator, isChecker },
) as unknown as CheckerFactory

