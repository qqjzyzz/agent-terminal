import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { CopilotKit } from '@copilotkit/react-core'
import '@copilotkit/react-ui/styles.css'
import { apiHeaders, apiUrl } from './api-config.js'
import { App } from './App.js'
import './index.css'

const COPILOTKIT_URL = apiUrl('/api/v1/copilotkit')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CopilotKit runtimeUrl={COPILOTKIT_URL} headers={apiHeaders()}>
      <App />
    </CopilotKit>
  </StrictMode>,
)
