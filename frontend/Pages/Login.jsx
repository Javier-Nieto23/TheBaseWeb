import { useState } from 'react'
import logo from '../images/logo.png'

function Login({ onBack, onSignIn }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)

  function handleSubmit(event) {
    event.preventDefault()
    onSignIn()
  }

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
          <span className="section-kicker">QUÉ BUENO TENERTE DE VUELTA</span>
          <h2>Inicia sesión</h2>
          <p className="login-intro">Ingresa a tu cuenta para continuar explorando.</p>
          <form onSubmit={handleSubmit}>
            <label htmlFor="email">Correo electrónico</label>
            <input
              autoComplete="email"
              id="email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="tu@correo.com"
              required
              type="email"
              value={email}
            />
            <div className="password-label">
              <label htmlFor="password">Contraseña</label>
              <a href="mailto:hola@manamarket.example?subject=Recuperar%20contrase%C3%B1a">¿La olvidaste?</a>
            </div>
            <div className="password-input">
              <input
                autoComplete="current-password"
                id="password"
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
            <button className="button button-gold login-submit" type="submit">Entrar a mi cuenta <span>→</span></button>
          </form>
          <p className="signup-prompt">¿Aún no tienes cuenta? <a href="mailto:hola@manamarket.example?subject=Crear%20cuenta">Únete a la comunidad</a></p>
          <div className="login-note"><span>✦</span> Tus datos siempre están protegidos.</div>
        </div>
        <div className="login-legal">Al continuar, aceptas nuestros <a href="#terminos">Términos de servicio</a> y <a href="#privacidad">Aviso de privacidad</a>.</div>
      </section>
    </main>
  )
}

export default Login
