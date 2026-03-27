import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react'
import { App } from './App.js'

vi.mock('@copilotkit/react-ui', () => ({
  CopilotChat: () => <div data-testid="copilot-chat">CopilotChat mock</div>,
}))

vi.mock('@copilotkit/react-core', () => ({
  useCopilotContext: () => ({ setThreadId: vi.fn() }),
}))

type SessionRow = { session_id: string; title: string; created_at: string; sandbox_id: string }
type MessageRow = { message_id: string; role: string; content: string; created_at: string }

function pathFromInput(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    try {
      const u = new URL(input, 'http://localhost')
      return u.pathname + u.search
    } catch {
      return input.split('?')[0] + (input.includes('?') ? '?' + input.split('?').slice(1).join('?') : '')
    }
  }
  if (input instanceof URL) return input.pathname + input.search
  return new URL(input.url).pathname + new URL(input.url).search
}

function jsonResponse(body: unknown, status = 200, ok = status >= 200 && status < 300) {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    json: async () => body,
  } as Response
}

function createFetchRouter() {
  const sessions: SessionRow[] = []
  const messagesBySession: Record<string, MessageRow[]> = {}

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const full = pathFromInput(input)
    const path = full.split('?')[0]
    const method = (init?.method ?? 'GET').toUpperCase()

    if (path.endsWith('/api/v1/me/sandbox') && method === 'GET') {
      return jsonResponse({ sandbox_id: 'sb-test', status: 'mock' })
    }
    if (path === '/api/v1/sessions' && method === 'GET') {
      return jsonResponse({ sessions })
    }
    if (path === '/api/v1/sessions' && method === 'POST') {
      const sid = `sess-${sessions.length + 1}`
      sessions.push({
        session_id: sid,
        title: '新会话',
        created_at: new Date().toISOString(),
        sandbox_id: 'sb-test',
      })
      return jsonResponse({ session_id: sid }, 201)
    }
    const sessionDetail = path.match(/^\/api\/v1\/sessions\/([^/]+)$/)
    if (sessionDetail && method === 'GET') {
      const id = sessionDetail[1]
      return jsonResponse({ messages: messagesBySession[id] ?? [] })
    }
    if (path.match(/^\/api\/v1\/sessions\/[^/]+\/messages$/) && method === 'POST') {
      const id = path.split('/')[4]
      if (!messagesBySession[id]) messagesBySession[id] = []
      return jsonResponse({ skill_versions: {} })
    }
    if (path.endsWith('/api/v1/skills/catalog') && method === 'GET') {
      return jsonResponse({ catalog: [] })
    }
    if (path === '/api/v1/skills' && method === 'GET') {
      return jsonResponse({ installed: [], agents_md: '' })
    }
    if (path.startsWith('/api/v1/skills/marketplace/search') && method === 'GET') {
      return jsonResponse({
        results: [
          {
            slug: 'git-commit-helper',
            owner: 'acme',
            name: 'Git Commit Helper',
            description: 'Conventional Commits messages for Chinese-friendly repos.',
            source_repo: 'https://example.com/repo',
            total_installs: 42,
          },
        ],
        marketplace: { contacted: true, base_url: 'https://hub.test', requested_url: '', http_status: 200, error: null },
      })
    }
    return jsonResponse({ message: `unhandled ${method} ${path}` }, 500, false)
  })

  return { fetchMock, sessions, messagesBySession }
}

class MockEventSource {
  static instances: MockEventSource[] = []
  url: string
  onerror: ((ev: Event) => void) | null = null
  addEventListener = vi.fn()
  close = vi.fn()
  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }
}

let router: ReturnType<typeof createFetchRouter>

beforeEach(() => {
  router = createFetchRouter()
  vi.stubGlobal('fetch', router.fetchMock)
  MockEventSource.instances = []
  vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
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

describe('App user workflows (E2E-style)', () => {
  it('switches to CopilotChat mode and shows embedded chat', async () => {
    const { container } = render(<App />)
    await waitFor(() => expect(router.fetchMock).toHaveBeenCalled())
    const sidebar = container.querySelector('.at-sidebar') as HTMLElement

    fireEvent.click(within(sidebar).getByRole('button', { name: 'CopilotChat' }))
    expect(await screen.findByTestId('copilot-chat')).toBeInTheDocument()
  })

  it('creates a session and enables the composer', async () => {
    const { container } = render(<App />)
    await waitFor(() => expect(router.fetchMock).toHaveBeenCalled())
    const sidebar = container.querySelector('.at-sidebar') as HTMLElement
    const main = container.querySelector('.at-main') as HTMLElement

    fireEvent.click(within(sidebar).getByRole('button', { name: '新建会话' }))

    const composer = await waitFor(() => {
      const el = main.querySelector('.at-composer__input') as HTMLInputElement | null
      expect(el).toBeTruthy()
      expect(el!.disabled).toBe(false)
      return el!
    })

    expect(composer.placeholder).toContain('输入消息')
    expect(within(main).getByRole('button', { name: '发送' })).toBeEnabled()
  })

  it('sends a message and calls the messages API', async () => {
    const { container } = render(<App />)
    await waitFor(() => expect(router.fetchMock).toHaveBeenCalled())
    const sidebar = container.querySelector('.at-sidebar') as HTMLElement
    const main = container.querySelector('.at-main') as HTMLElement
    fireEvent.click(within(sidebar).getByRole('button', { name: '新建会话' }))

    const composer = await waitFor(() => {
      const el = main.querySelector('.at-composer__input') as HTMLInputElement | null
      expect(el).toBeTruthy()
      expect(el!.disabled).toBe(false)
      return el!
    })
    fireEvent.change(composer, { target: { value: 'hello e2e' } })
    fireEvent.click(within(main).getByRole('button', { name: '发送' }))

    await waitFor(() => {
      const posts = router.fetchMock.mock.calls.filter(
        ([u, init]) => pathFromInput(u as RequestInfo).includes('/messages') && (init?.method ?? 'GET').toUpperCase() === 'POST',
      )
      expect(posts.length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getByText('hello e2e')).toBeInTheDocument()
  })

  it('disables marketplace search when query is shorter than 2 characters', async () => {
    const { container } = render(<App />)
    await waitFor(() => expect(router.fetchMock).toHaveBeenCalled())

    const sidebar = container.querySelector('.at-sidebar') as HTMLElement
    const mktInput = within(sidebar).getByPlaceholderText('搜索技能…')
    fireEvent.change(mktInput, { target: { value: 'a' } })

    const searchBtn = within(sidebar).getByRole('button', { name: '搜索' })
    expect(searchBtn).toBeDisabled()
  })

  it('runs marketplace search and shows a result tile', async () => {
    const { container } = render(<App />)
    await waitFor(() => expect(router.fetchMock).toHaveBeenCalled())

    const sidebar = container.querySelector('.at-sidebar') as HTMLElement
    const mktInput = within(sidebar).getByPlaceholderText('搜索技能…')
    fireEvent.change(mktInput, { target: { value: 'demo' } })
    fireEvent.click(within(sidebar).getByRole('button', { name: '搜索' }))

    await waitFor(() => {
      expect(within(sidebar).getByText('Git Commit Helper')).toBeInTheDocument()
    })
    expect(within(sidebar).getByRole('button', { name: '安装' })).toBeInTheDocument()
  })
})
