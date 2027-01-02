import { migrateSession } from './services/session'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { QueryProvider } from './providers/QueryProvider.tsx'
import { watchDeployments } from './services/deployments'

if (import.meta.env.PROD) watchDeployments()

function mount() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryProvider>
        <App />
      </QueryProvider>
    </StrictMode>,
  )
}
void migrateSession().then(mount, mount)
