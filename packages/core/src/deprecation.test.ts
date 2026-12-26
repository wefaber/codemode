import { describe, expect, test } from 'bun:test'
import { Type } from '@sinclair/typebox'
import {
  buildSpec,
  checkDeprecation,
  createRegistry,
  defineOp,
  describeDeprecation,
  isDay,
  renderDts,
} from './index.ts'

const base = {
  summary: 'Lists every item.',
  input: Type.Object({}),
  output: Type.Null(),
  handler: () => null,
}

const search = defineOp({
  ...base,
  id: 'todo.items.search',
  scope: 'todo:read',
  summary: 'Finds items.',
})

describe('deprecation mark', () => {
  test('accepts a replacement, a sunset day and a one-line reason', () => {
    expect(() =>
      checkDeprecation('todo.items.list', {
        replacedBy: 'todo.items.search',
        sunset: '2027-03-01',
        reason: 'search filters on the server',
      }),
    ).not.toThrow()
    expect(() => checkDeprecation('todo.items.list', {})).not.toThrow()
  })

  test('refuses what a model could not act on', () => {
    const bad: [unknown, RegExp][] = [
      ['soon', /must be an object/],
      [{ replacedBy: 'search' }, /product.resource.verb/],
      [{ replacedBy: 'todo.items.list' }, /itself/],
      [{ sunset: '2027-02-30' }, /YYYY-MM-DD/],
      [{ sunset: '1 March' }, /YYYY-MM-DD/],
      [{ reason: '' }, /one line/],
      [{ reason: 'a\nb' }, /one line/],
      [{ reason: 'x'.repeat(201) }, /one line/],
      [{ until: '2027-03-01' }, /unknown field deprecated.until/],
    ]
    for (const [mark, error] of bad)
      expect(() => checkDeprecation('todo.items.list', mark)).toThrow(error)
  })

  test('isDay only takes real calendar days', () => {
    expect(isDay('2028-02-29')).toBe(true)
    expect(isDay('2027-02-29')).toBe(false)
    expect(isDay('2027-3-1')).toBe(false)
  })

  test('describes the mark in one line', () => {
    expect(
      describeDeprecation({
        replacedBy: 'todo.items.search',
        sunset: '2027-03-01',
        reason: 'faster',
      }),
    ).toBe('use todo.items.search, until 2027-03-01: faster')
    expect(describeDeprecation({ reason: 'faster' })).toBe('faster')
    expect(describeDeprecation({})).toBe('')
  })

  test('defineOp checks the mark at import time', () => {
    expect(() =>
      defineOp({
        ...base,
        id: 'todo.items.list',
        scope: 'todo:read',
        deprecated: { sunset: 'tomorrow' },
      }),
    ).toThrow(/sunset/)
  })

  test('a replacement in the same product must exist; another product may be elsewhere', () => {
    const list = defineOp({
      ...base,
      id: 'todo.items.list',
      scope: 'todo:read',
      deprecated: { replacedBy: 'todo.items.search' },
    })
    expect(() =>
      createRegistry({ product: 'todo', version: '1.0.0', ops: [list] }),
    ).toThrow(/does not exist/)
    expect(() =>
      createRegistry({
        product: 'todo',
        version: '1.0.0',
        ops: [list, search],
      }),
    ).not.toThrow()
    const moved = defineOp({
      ...base,
      id: 'todo.items.get',
      scope: 'todo:read',
      deprecated: { replacedBy: 'tasks.items.get' },
    })
    expect(() =>
      createRegistry({ product: 'todo', version: '1.0.0', ops: [moved] }),
    ).not.toThrow()
  })

  test('is published in spec.json and as @deprecated in client.d.ts', () => {
    const registry = createRegistry({
      product: 'todo',
      version: '1.1.0',
      ops: [
        defineOp({
          ...base,
          id: 'todo.items.list',
          scope: 'todo:read',
          deprecated: { replacedBy: 'todo.items.search', sunset: '2027-03-01' },
        }),
        search,
      ],
    })
    const spec = buildSpec(registry as never)
    expect(spec.ops[0]!.deprecated).toEqual({
      replacedBy: 'todo.items.search',
      sunset: '2027-03-01',
    })
    expect(spec.ops[1]).not.toHaveProperty('deprecated')
    expect(renderDts(registry as never)).toContain(
      '/** Lists every item. [todo:read] @deprecated use todo.items.search, until 2027-03-01 */',
    )
  })
})
