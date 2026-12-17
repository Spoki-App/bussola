import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@fontsource-variable/instrument-sans/wdth.css'

import App from './App'
import './index.css'
import { followLaunches } from './launch'
import { applyCodeFont, loadCodeFont } from './settings/codeFont'
import { syncAutoSync } from './settings/autoSync'
import { syncDiffWrap } from './settings/diffWrap'
import { syncTheme } from './settings/theme'

applyCodeFont(loadCodeFont())
syncAutoSync()
syncDiffWrap()
syncTheme()
followLaunches()

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined)
}

const queryClient = new QueryClient()
const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Missing #root element')
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
