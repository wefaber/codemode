import { describe, expect, test } from 'bun:test'
import { buildSchema, parse, validate, type ValidationRule } from 'graphql'
import { limitsPlugin, MAX_DEPTH } from './limits.ts'

const schema = buildSchema(
  'type Query { a: Node } type Node { b: Node id: ID }',
)

const errorsFor = (query: string) => {
  const plugin = limitsPlugin()
  const rules: ValidationRule[] = []
  plugin.onValidate?.({
    addValidationRule: (rule) => {
      rules.push(rule)
    },
  } as Parameters<NonNullable<typeof plugin.onValidate>>[0])
  return validate(schema, parse(query), rules)
}

const nested = (levels: number) => {
  let text = levels > 1 ? 'id' : 'a'
  for (let level = levels - 1; level >= 1; level -= 1) {
    const field = level === 1 ? 'a' : 'b'
    text = `${field} { ${text} }`
  }
  return `{ ${text} }`
}

describe('query depth limit', () => {
  test(`refuses queries deeper than ${MAX_DEPTH} levels`, () => {
    const ok = errorsFor(nested(MAX_DEPTH))
    expect(ok.map((error) => error.extensions.code)).not.toContain(
      'QUERY_TOO_DEEP',
    )
    const deep = errorsFor(nested(MAX_DEPTH + 2))
    expect(deep[0]?.extensions.code).toBe('QUERY_TOO_DEEP')
  })
})
