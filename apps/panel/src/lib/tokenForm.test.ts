import { describe, expect, test } from 'bun:test'
import {
  bytesError,
  callsError,
  daysError,
  labelError,
  scopesError,
} from './tokenForm.ts'

describe('token form validation', () => {
  test('label', () => {
    expect(labelError('  ')).toBe('Falta el nombre del agente')
    expect(labelError('x'.repeat(81))).toBe(
      'El nombre no puede pasar de 80 caracteres',
    )
    expect(labelError('ok')).toBeNull()
  })

  test('scopes and days', () => {
    expect(scopesError(0)).toBe('Elegí al menos un scope')
    expect(scopesError(1)).toBeNull()
    expect(daysError('')).toBeNull()
    expect(daysError('0')).toBe(
      'La duración va de 1 a 3650 días, o vacía para que no venza',
    )
    expect(daysError('3650')).toBeNull()
    expect(daysError('3651')).toBe(
      'La duración va de 1 a 3650 días, o vacía para que no venza',
    )
  })

  test('limits', () => {
    expect(callsError('', 'el límite global')).toBeNull()
    expect(callsError('1000001', 'el límite global')).toBe(
      'Las llamadas por minuto van de 1 a 1000000, o vacío para el límite global',
    )
    expect(callsError('10', 'el límite global')).toBeNull()
    expect(bytesError('1099511627777', 'el límite global')).toBe(
      'Los bytes por día van de 1 a 1099511627776, o vacío para el límite global',
    )
    expect(bytesError('2048', 'el límite global')).toBeNull()
  })
})
