import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import axios from 'axios'
import './index.css'
import App from './App.jsx'

const apiBaseUrl = import.meta.env.VITE_API_URL?.trim()

if (apiBaseUrl && apiBaseUrl !== '/api') {
  axios.defaults.baseURL = apiBaseUrl.replace(/\/+$/, '')
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
