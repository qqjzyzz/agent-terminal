import { describe, expect, it } from 'vitest'
import { extractOpencodeText } from './opencode-message-utils.js'

describe('extractOpencodeText', () => {
  it('extracts text from standard parts response', () => {
    const out = extractOpencodeText({
      parts: [
        { type: 'step-start' },
        { type: 'text', text: 'hello' },
      ],
    })
    expect(out).toBe('hello')
  })

  it('extracts text from wrapped message.parts response', () => {
    const out = extractOpencodeText({
      message: {
        parts: [{ type: 'text', text: 'wrapped' }],
      },
    })
    expect(out).toBe('wrapped')
  })

  it('extracts text from messages list response', () => {
    const out = extractOpencodeText({
      messages: [
        { parts: [{ type: 'text', text: 'first' }] },
        { message: { parts: [{ type: 'text', text: 'last' }] } },
      ],
    })
    expect(out).toBe('last')
  })

  it('filters out synthetic text parts', () => {
    const out = extractOpencodeText({
      parts: [{ type: 'text', text: 'synthetic-text', synthetic: true }],
    })
    expect(out).toBe('')
  })

  it('prefers assistant role in messages list', () => {
    const out = extractOpencodeText({
      messages: [
        { role: 'assistant', parts: [{ type: 'text', text: 'assistant-reply' }] },
        { role: 'user', parts: [{ type: 'text', text: 'user-msg' }] },
      ],
    })
    expect(out).toBe('assistant-reply')
  })
})
