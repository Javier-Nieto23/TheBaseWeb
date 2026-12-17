import { useState } from 'react'
import Dashboard from './Pages/Dashboard.jsx'
import Login from './Pages/Login.jsx'

function App() {
  const [page, setPage] = useState('dashboard')
  const [signedIn, setSignedIn] = useState(false)

  function handleSignIn() {
    setSignedIn(true)
    setPage('dashboard')
  }

  return page === 'login' ? (
    <Login onBack={() => setPage('dashboard')} onSignIn={handleSignIn} />
  ) : (
    <Dashboard
      signedIn={signedIn}
      onSignIn={() => setPage('login')}
    />
  )
}

export default App
