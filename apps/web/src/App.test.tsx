import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { App } from './App.js'

vi.mock('@copilotkit/react-ui', () => ({
  CopilotChat: () => <div data-testid="copilot-chat">CopilotChat mock</div>,
}))

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ sessions: [], sandbox_id: 'test', status: 'mock', catalog: [], installed: [], agents_md: '' }),
    }),
  )
  vi.stubGlobal('EventSource', vi.fn())
})

describe('App', () => {
  it('renders the sidebar brand', () => {
    const { container } = render(<App />)
    expect(container.querySelector('.at-brand')).toHaveTextContent('Agent Terminal')
  })

  it('renders empty-state prompt when no session selected', () => {
    const { container } = render(<App />)
    expect(container.querySelector('.at-thread__empty')).toHaveTextContent('请选择或创建会话')
  })

  it('renders "新建会话" button', () => {
    render(<App />)
    const btns = screen.getAllByText('新建会话')
    expect(btns.length).toBeGreaterThanOrEqual(1)
  })

  it('renders marketplace search input', () => {
    render(<App />)
    const inputs = screen.getAllByPlaceholderText('搜索技能…')
    expect(inputs.length).toBeGreaterThanOrEqual(1)
  })
})
