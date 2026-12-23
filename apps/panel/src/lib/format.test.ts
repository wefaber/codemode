import { describe, expect, test } from 'bun:test'
import { bytes, duration, ms, relative, usage } from './format.ts'

describe('panel formatting', () => {
  test('bytes, durations and latencies read in Spanish', () => {
    expect(bytes(512)).toBe('512 B')
    expect(bytes(10 * 1024 * 1024)).toBe('10 MB')
    expect(bytes(1536)).toBe('1,5 KB')
    expect(ms(null)).toBe('—')
    expect(ms(42.4)).toBe('42 ms')
    expect(ms(1500)).toBe('1,5 s')
    expect(duration(90 * 60_000)).toBe('1 h 30 min')
    expect(duration(50 * 3_600_000)).toBe('2 d 2 h')
  })

  test('relative times', () => {
    expect(relative(1_000, 2_000)).toBe('recién')
    expect(relative(0, 3 * 60_000)).toBe('hace 3 min')
    expect(relative(2 * 86_400_000, 0)).toBe('en 2 d')
    expect(relative(0, 2 * 3_600_000)).toBe('hace 2 h')
    expect(relative(0, 30_000)).toBe('hace 30 s')
  })

  test('budget tone', () => {
    expect(usage(0, 600).tone).toBe('ok')
    expect(usage(480, 600).tone).toBe('high')
    expect(usage(600, 600)).toEqual({ share: 1, tone: 'full' })
    expect(usage(5, 0).share).toBe(0)
  })
})
