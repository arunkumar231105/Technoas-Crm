import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import { ToastProvider } from './components/ToastContext.jsx'
import './index.css'
import { initTheme } from './lib/theme.js'
import { initUi } from './lib/uiPref.js'
import { initViewport } from './lib/viewport.js'
import { initSkin } from './lib/skin.js'
import { registerServiceWorker, refreshPushSubscription } from './lib/push.js'

// React render hone se pehle — warna ek pal ke liye safed page jhalak jata hai
// aur phir dark ho jata hai, jo aankh ko chubhta hai.
initTheme()
// CRM ka rang (default ya Techno Cas laal) — theme ki tarah, render se pehle.
initSkin()
// "Naya look" chalu hai ya nahi — pehle hi lag jaye, warna purana look ek pal jhalakta hai.
initUi()
// Phone par keyboard ke hisaab se asal oonchai (index.css `--app-h`).
initViewport()
// Phone par naye message ki khabar (Web Push) — service worker + pata taaza.
registerServiceWorker()
setTimeout(refreshPushSubscription, 4000)

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <App />
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>
)
