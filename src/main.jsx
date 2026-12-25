import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './index.css'

// Report browser errors to the admin error log (deduped server-side; capped per page load)
let reported = 0
const report = (message, stack) => {
  if (reported >= 5 || !message) return
  reported += 1
  try {
    fetch('/api/errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: String(message).slice(0, 500), stack: stack ? String(stack).slice(0, 4000) : null, path: window.location.pathname }),
      keepalive: true,
    }).catch(() => {})
  } catch { /* never let reporting break the page */ }
}
window.addEventListener('error', (e) => {
  if (!e.error && /^Script error\.?$/.test(e.message || '')) return   // cross-origin noise
  report(e.message, e.error?.stack)
})
window.addEventListener('unhandledrejection', (e) => report(e.reason?.message || e.reason, e.reason?.stack))

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
)
