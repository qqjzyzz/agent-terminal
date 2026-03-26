import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { CopilotKit } from '@copilotkit/react-core'
import '@copilotkit/react-ui/styles.css'
import { App } from './App.js'
import './index.css'

const COPILOTKIT_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '') + '/api/v1/copilotkit'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CopilotKit runtimeUrl={COPILOTKIT_URL}>
      <App />
    </CopilotKit>
  </StrictMode>,
)
