import {
  Checker,
  CheckerError,
} from './checker'

const isTwenty = Checker('=', 20)

console.log(Checker.run(isTwenty, 9)) // [false, 'is not 20']
console.log(Checker.run(isTwenty, 20)) // [true, 'is equal 20']

const describedTwenty = Checker('=', 20).desc('等于20')
console.log(Checker.run(describedTwenty, 9)) // [false, '等于20']
console.log(Checker.run(describedTwenty, 20)) // [true, 'is equal 20']

let unknownValue: unknown = 20
if (isTwenty.is(unknownValue)) {
  const narrowed: number = unknownValue
  console.log(narrowed)
}

const assertTask = Checker.toValidator(isTwenty)
try {
  assertTask(9)
} catch (error) {
  console.log(error instanceof CheckerError, (error as Error).message)
}

const lessThanNine = Checker('<', 9)
const greaterThanNine = Checker('>', 9)

console.log(Checker.run(lessThanNine, 8))
console.log(Checker.run(greaterThanNine, 10))

const teenAgeChecker = Checker.combine(
  Checker('>=', 12),
  Checker('<', 20),
)
console.log(Checker.run(teenAgeChecker, 15))
console.log(Checker.run(teenAgeChecker, 21))

const describedTeenAge = teenAgeChecker.desc('需要是青少年')
console.log(Checker.run(describedTeenAge, 21)) // [false, '需要是青少年']

const objectSchema = Checker('=', { foo: 23 })
console.log(Checker.run(objectSchema, { foo: 23 }))

const objectPropertySchema = Checker('object_property', {
  foo: isTwenty,
  child_obj: { foo: 233 },
  re_obj: Checker('object_property', {
    ccc: isTwenty,
  }),
})
console.log(Checker.run(objectPropertySchema, {
  foo: 20,
  child_obj: { foo: 233 },
  re_obj: { ccc: 20 },
}))
console.log(Checker.run(objectPropertySchema, {
  foo: 9,
  child_obj: { foo: 233 },
  re_obj: { ccc: 20 },
}))

const arraySchema = Checker('=', [1, 2, 3])
console.log(Checker.run(arraySchema, [1, 2, 3]))
console.log(Checker.run(arraySchema, [1, 2, 4]))

const arrayItemSchema = Checker('array_item', isTwenty)
console.log(Checker.run(arrayItemSchema, [20, 20]))
console.log(Checker.run(arrayItemSchema, [20, 9]))

const checkNonEmpty = Checker<string>('需要是 string 类型且非空', value => (
  typeof value === 'string' && value.trim().length !== 0
))
console.log(Checker.run(checkNonEmpty, 'hello'))
console.log(Checker.run(checkNonEmpty, '   '))

const fn = () => 1
const fnSchema = Checker('=', { fn })
console.log(Checker.run(fnSchema, { fn })) // true，函数按引用比较
console.log(Checker.run(fnSchema, { fn: () => 1 })) // false

console.log(Checker.isChecker(isTwenty)) // true

const fakeChecker = Object.assign(() => [true, 'fake'] as const, {
  $_IsChecker: true,
})
console.log(Checker.isChecker(fakeChecker)) // false
