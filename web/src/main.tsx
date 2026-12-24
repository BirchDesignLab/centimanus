import '@fontsource/marcellus/400.css'
import '@fontsource/spectral/400.css'
import '@fontsource/spectral/400-italic.css'
import '@fontsource/spectral/500.css'
import '@fontsource/spectral/600.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

const root = document.getElementById('root')
if (root) {
  const App = new URLSearchParams(location.search).has('atlas')
    ? (await import('./atlas/Atlas.tsx')).Atlas
    : (await import('./App.tsx')).App
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
