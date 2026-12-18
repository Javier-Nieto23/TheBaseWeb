import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../api.js'
import logo from '../images/logo.png'

let initializedGoogleClientId = null
let googleCredentialHandler = null

function loadGoogleIdentityServices() {
  const identityApi = window.google?.accounts?.id
  if (identityApi) return Promise.resolve(identityApi)

  return new Promise((resolve, reject) => {
    let script = document.querySelector('script[data-google-identity-services]')
    if (script?.dataset.loaded === 'true') {
      script.remove()
      script = null
    }

    if (!script) {
      script = document.createElement('script')
      script.dataset.googleIdentityServices = 'true'
      script.async = true
      script.defer = true
      script.src = 'https://accounts.google.com/gsi/client?hl=es'
    }

    function cleanup() {
      script.removeEventListener('load', handleLoad)
      script.removeEventListener('error', handleError)
    }

    function handleLoad() {
      cleanup()
      const loadedApi = window.google?.accounts?.id
      if (!loadedApi) {
        script.remove()
        reject(new Error('Google Identity Services no quedó disponible.'))
        return
      }

      script.dataset.loaded = 'true'
      resolve(loadedApi)
    }

    function handleError() {
      cleanup()
      script.remove()
      reject(new Error('No se pudo cargar el inicio de sesión de Google.'))
    }

    script.addEventListener('load', handleLoad, { once: true })
    script.addEventListener('error', handleError, { once: true })

    if (!script.isConnected) {
      document.head.appendChild(script)
    }
  })
}

function Login({ onBack, onSignIn }) {
  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [fullName, setFullName] = useState('')
  const [password, setPassword] = useState('')
  const [isRegistering, setIsRegistering] = useState(false)
  const [formSubmitting, setFormSubmitting] = useState(false)
  const [authError, setAuthError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [googleButtonLoading, setGoogleButtonLoading] = useState(true)
  const [googleVerifying, setGoogleVerifying] = useState(false)
  const [googleConfirmation, setGoogleConfirmation] = useState(null)
  const [googleConfirming, setGoogleConfirming] = useState(false)
  const [googleError, setGoogleError] = useState('')
  const googleButtonRef = useRef(null)
  const googleVerificationInProgress = useRef(false)

  async function handleSubmit(event) {
    event.preventDefault()
    if (formSubmitting) return

    setFormSubmitting(true)
    setAuthError('')

    try {
      const response = await apiFetch(
        isRegistering ? '/api/auth/register' : '/api/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(isRegistering
            ? { email, username, password, fullName }
            : { identifier: email, password }),
        },
      )
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'No se pudo completar la solicitud.')
      }

      if (!data.user || typeof data.user.username !== 'string') {
        throw new Error('El servidor devolvió una respuesta de autenticación inválida.')
      }

      onSignIn(data.user)
    } catch (error) {
      console.error('Email authentication failed:', error.message)
      setAuthError(
        error instanceof TypeError
          ? 'No se pudo conectar con el servidor. Inténtalo de nuevo.'
          : error.message,
      )
      setFormSubmitting(false)
    }
  }

  function toggleRegistration() {
    setIsRegistering((registering) => !registering)
    setAuthError('')
  }

  const handleGoogleCredential = useCallback(async (credentialResponse) => {
    if (googleVerificationInProgress.current) return

    const credential = credentialResponse?.credential
    if (typeof credential !== 'string' || credential.length === 0) {
      setGoogleError('Google no devolvió una credencial válida.')
      return
    }

    googleVerificationInProgress.current = true
    setGoogleVerifying(true)
    setGoogleError('')

    try {
      const response = await apiFetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential }),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'No se pudo verificar la cuenta de Google.')
      }

      if (data.requiresConfirmation === true) {
        if (
          !data.profile ||
          typeof data.profile.email !== 'string' ||
          !['create', 'link'].includes(data.action)
        ) {
          throw new Error('El servidor devolvió una solicitud de confirmación inválida.')
        }

        setGoogleConfirmation({ credential, profile: data.profile, action: data.action })
        setGoogleVerifying(false)
        return
      }

      if (!data.user || typeof data.user.email !== 'string') {
        throw new Error('El servidor devolvió una respuesta de inicio de sesión inválida.')
      }

      onSignIn(data.user)
    } catch (error) {
      console.error('Google sign-in failed:', error.message)
      setGoogleError(
        error instanceof TypeError
          ? 'No se pudo conectar con el backend para verificar la cuenta.'
          : error.message,
      )
      setGoogleVerifying(false)
    } finally {
      googleVerificationInProgress.current = false
    }
  }, [onSignIn])

  async function confirmGoogleAccount() {
    if (!googleConfirmation || googleConfirming) return

    setGoogleConfirming(true)
    setGoogleError('')
    try {
      const response = await apiFetch('/api/auth/google/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: googleConfirmation.credential }),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'No se pudo confirmar la cuenta de Google.')
      }
      if (!data.user || typeof data.user.username !== 'string') {
        throw new Error('El servidor devolvió una respuesta de autenticación inválida.')
      }

      onSignIn(data.user)
    } catch (error) {
      console.error('Google account confirmation failed:', error.message)
      setGoogleError(
        error instanceof TypeError
          ? 'No se pudo conectar con el servidor para confirmar la cuenta.'
          : error.message,
      )
      setGoogleConfirming(false)
    }
  }

  function cancelGoogleConfirmation() {
    if (googleConfirming) return
    setGoogleConfirmation(null)
    setGoogleError('')
  }

  useEffect(() => {
    let isActive = true

    async function initializeGoogleButton() {
      setGoogleButtonLoading(true)
      setGoogleError('')

      try {
        const configResponse = await apiFetch('/api/auth/google/config')
        const config = await configResponse.json()

        if (!configResponse.ok) {
          throw new Error(config.error || 'No se pudo cargar la configuración de Google.')
        }

        if (typeof config.clientId !== 'string' || !config.clientId.trim()) {
          throw new Error('El servidor no devolvió un Client ID válido de Google.')
        }

        const identityApi = await loadGoogleIdentityServices()
        if (!isActive || !googleButtonRef.current) return

        googleCredentialHandler = handleGoogleCredential
        if (initializedGoogleClientId !== config.clientId) {
          identityApi.initialize({
            client_id: config.clientId,
            callback: (credentialResponse) => googleCredentialHandler?.(credentialResponse),
            auto_select: false,
            context: 'signin',
          })
          initializedGoogleClientId = config.clientId
        }
        identityApi.renderButton(googleButtonRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: String(Math.min(380, Math.max(200, googleButtonRef.current.clientWidth))),
        })
        setGoogleButtonLoading(false)
      } catch (error) {
        if (!isActive) return

        console.error('Google sign-in initialization failed:', error.message)
        setGoogleError(
          error instanceof TypeError
            ? 'No se pudo conectar con el backend para cargar Google.'
            : error.message,
        )
        setGoogleButtonLoading(false)
      }
    }

    initializeGoogleButton()
    return () => {
      isActive = false
    }
  }, [handleGoogleCredential])

  return (
    <main className="login-page">
      <section className="login-art-panel">
        <button className="login-back" onClick={onBack} type="button">← Volver a la tienda</button>
        <div className="login-art-content">
          <p className="eyebrow"><span /> EL MULTIVERSO TE ESPERA</p>
          <h1>Tu próxima<br /><em>aventura</em><br />comienza aquí.</h1>
          <p className="login-art-caption">Un lugar para encontrar las cartas que hacen único tu juego.</p>
        </div>
        <div className="login-panel-foot">
          <img src={logo} alt="The Base" />
          <span>JUEGA A TU MANERA</span>
        </div>
      </section>
      <section className="login-form-panel">
        <a className="brand login-brand" href="#inicio" onClick={(event) => { event.preventDefault(); onBack() }}>
          <img className="brand-logo" src={logo} alt="The Base" />
        </a>
        <div className="login-form-wrap">
          {googleConfirmation ? (
            <section
              aria-labelledby="google-confirmation-title"
              className="google-confirmation"
              role="region"
            >
              <span className="section-kicker">CONFIRMA TU CUENTA</span>
              <h2 id="google-confirmation-title">¿Continuar con Google?</h2>
              <p className="login-intro">
                {googleConfirmation.action === 'link'
                  ? 'Encontramos una cuenta con este correo. Al continuar, vincularemos Google a esa cuenta.'
                  : 'Al continuar, crearemos tu cuenta de The Base con el correo verificado de Google.'}
              </p>
              <div className="google-confirmation-profile">
                <span aria-hidden="true">
                  {(googleConfirmation.profile.fullName || 'G').charAt(0).toUpperCase()}
                </span>
                <div>
                  <strong>{googleConfirmation.profile.fullName}</strong>
                  <p>{googleConfirmation.profile.email}</p>
                </div>
              </div>
              <p className="google-confirmation-note">
                Esta confirmación solo se solicita la primera vez que vinculas esta cuenta.
              </p>
              {googleError && <p className="google-login-error" role="alert">{googleError}</p>}
              <div className="google-confirmation-actions">
                <button
                  className="google-confirmation-cancel"
                  disabled={googleConfirming}
                  onClick={cancelGoogleConfirmation}
                  type="button"
                >
                  Cancelar
                </button>
                <button
                  className="button button-gold"
                  disabled={googleConfirming}
                  onClick={confirmGoogleAccount}
                  type="button"
                >
                  {googleConfirming
                    ? 'Confirmando...'
                    : googleConfirmation.action === 'link'
                      ? 'Vincular cuenta'
                      : 'Crear cuenta'}
                </button>
              </div>
            </section>
          ) : (
            <>
              <span className="section-kicker">QUÉ BUENO TENERTE DE VUELTA</span>
              <h2>{isRegistering ? 'Crear cuenta' : 'Inicia sesión'}</h2>
              <p className="login-intro">
                {isRegistering
                  ? 'Únete a The Base para guardar tus cartas favoritas.'
                  : 'Ingresa a tu cuenta para continuar explorando.'}
              </p>
              <div className="google-login-area">
                <div aria-label="Iniciar sesión con Google" className="google-login-button" ref={googleButtonRef} />
                {googleButtonLoading && !googleError && (
                  <p className="google-login-status" role="status">Cargando acceso con Google…</p>
                )}
                {googleVerifying && (
                  <p className="google-login-status" role="status">Verificando tu cuenta…</p>
                )}
                {googleError && <p className="google-login-error" role="alert">{googleError}</p>}
              </div>
              <div className="login-divider">
                <span>{isRegistering ? 'o regístrate con correo' : 'o continúa con correo'}</span>
              </div>
              <form onSubmit={handleSubmit}>
                {isRegistering && (
                  <>
                    <label htmlFor="full-name">Nombre completo</label>
                    <input
                      autoComplete="name"
                      id="full-name"
                      maxLength={150}
                      onChange={(event) => setFullName(event.target.value)}
                      placeholder="Tu nombre completo"
                      required
                      type="text"
                      value={fullName}
                    />
                    <label htmlFor="username">Nombre de usuario</label>
                    <input
                      autoComplete="username"
                      id="username"
                      maxLength={100}
                      onChange={(event) => setUsername(event.target.value)}
                      placeholder="tu_usuario"
                      required
                      type="text"
                      value={username}
                    />
                  </>
                )}
                <label htmlFor="email">
                  {isRegistering ? 'Correo electrónico' : 'Correo o nombre de usuario'}
                </label>
                <input
                  autoComplete={isRegistering ? 'email' : 'username'}
                  id="email"
                  maxLength={254}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder={isRegistering ? 'tu@correo.com' : 'Correo o usuario'}
                  required
                  type={isRegistering ? 'email' : 'text'}
                  value={email}
                />
                <div className="password-label">
                  <label htmlFor="password">Contraseña</label>
                  {!isRegistering && (
                    <a href="mailto:hola@manamarket.example?subject=Recuperar%20contrase%C3%B1a">
                      ¿La olvidaste?
                    </a>
                  )}
                </div>
                <div className="password-input">
                  <input
                    autoComplete={isRegistering ? 'new-password' : 'current-password'}
                    id="password"
                    maxLength={128}
                    minLength={isRegistering ? 8 : undefined}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="••••••••"
                    required
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                  />
                  <button onClick={() => setShowPassword((visible) => !visible)} type="button">
                    {showPassword ? 'Ocultar' : 'Mostrar'}
                  </button>
                </div>
                {authError && <p className="login-auth-error" role="alert">{authError}</p>}
                <button
                  className="button button-gold login-submit"
                  disabled={formSubmitting}
                  type="submit"
                >
                  {formSubmitting
                    ? 'Procesando...'
                    : isRegistering
                      ? 'Crear cuenta'
                      : 'Entrar a mi cuenta'}
                  <span>→</span>
                </button>
              </form>
              <p className="signup-prompt">
                {isRegistering ? '¿Ya tienes cuenta?' : '¿Aún no tienes cuenta?'}
                <button onClick={toggleRegistration} type="button">
                  {isRegistering ? 'Inicia sesión' : 'Crear cuenta'}
                </button>
              </p>
              <div className="login-note"><span>✦</span> Tus datos siempre están protegidos.</div>
            </>
          )}
        </div>
        <div className="login-legal">Al continuar, aceptas nuestros <a href="#terminos">Términos de servicio</a> y <a href="#privacidad">Aviso de privacidad</a>.</div>
      </section>
    </main>
  )
}

export default Login
