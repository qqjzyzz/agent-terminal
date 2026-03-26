import { vi, beforeAll, afterAll } from 'vitest'

const originalError = console.error
const originalWarn = console.warn

const SUPPRESSED_PATTERNS = [
  /marketplace/i,
  /INTERNAL_SERVICE_TOKEN/,
  /opencode SSE/i,
  /sse write failed/i,
  /skill reload failed/i,
  /docker-sandbox/i,
  /audit prune error/i,
]

function shouldSuppress(args: unknown[]): boolean {
  const text = args.map(String).join(' ')
  return SUPPRESSED_PATTERNS.some((p) => p.test(text))
}

beforeAll(() => {
  console.error = vi.fn((...args: unknown[]) => {
    if (!shouldSuppress(args)) originalError(...args)
  })
  console.warn = vi.fn((...args: unknown[]) => {
    if (!shouldSuppress(args)) originalWarn(...args)
  })
})

afterAll(() => {
  console.error = originalError
  console.warn = originalWarn
})
