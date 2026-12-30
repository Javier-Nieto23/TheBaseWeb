import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const sessionCookieName = 'thebase_session'
const sessionDurationMs = 7 * 24 * 60 * 60 * 1000
const userFields = 'id, username, full_name AS "fullName", email, role'

async function hashPassword(password) {
  const salt = randomBytes(16)
  const derivedKey = await scrypt(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  })

  return `$scrypt$16384$8$1$${salt.toString('base64url')}$${derivedKey.toString('base64url')}`
}

async function verifyPassword(password, savedPassword) {
  if (savedPassword.startsWith('$scrypt$')) {
    const [, algorithm, cost, blockSize, parallelism, saltValue, keyValue] = savedPassword.split('$')
    if (
      algorithm !== 'scrypt' ||
      cost !== '16384' ||
      blockSize !== '8' ||
      parallelism !== '1' ||
      !saltValue ||
      !keyValue
    ) {
      return { valid: false, needsUpgrade: false }
    }

    const salt = Buffer.from(saltValue, 'base64url')
    const expectedKey = Buffer.from(keyValue, 'base64url')
    const actualKey = await scrypt(password, salt, expectedKey.length, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 128 * 1024 * 1024,
    })

    return {
      valid: expectedKey.length === actualKey.length && timingSafeEqual(expectedKey, actualKey),
      needsUpgrade: false,
    }
  }

  const savedValue = Buffer.from(savedPassword)
  const suppliedValue = Buffer.from(password)
  const valid = savedValue.length === suppliedValue.length
    && timingSafeEqual(savedValue, suppliedValue)

  return { valid, needsUpgrade: valid }
}

function getPublicUser(user) {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
  }
}

function validateRegistration(input) {
  const { email, username, password, fullName } = input || {}

  if (
    typeof email !== 'string' ||
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    typeof fullName !== 'string'
  ) {
    throw new AuthError(400, 'Completa nombre, usuario, correo y contraseña.')
  }

  const normalizedEmail = email.trim().toLowerCase()
  const normalizedUsername = username.trim().toLowerCase()
  const normalizedFullName = fullName.trim().replace(/\s+/g, ' ')

  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new AuthError(400, 'Ingresa un correo electrónico válido.')
  }

  if (
    normalizedUsername.length < 3 ||
    normalizedUsername.length > 100 ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(normalizedUsername)
  ) {
    throw new AuthError(400, 'El usuario debe tener entre 3 y 100 caracteres y usar letras, números, punto, guion o guion bajo.')
  }

  if (!normalizedFullName || normalizedFullName.length > 150) {
    throw new AuthError(400, 'El nombre completo debe tener entre 1 y 150 caracteres.')
  }

  const passwordLength = [...password].length
  if (
    passwordLength < 8 ||
    Buffer.byteLength(password, 'utf8') > 128 ||
    password.trim().length === 0
  ) {
    throw new AuthError(400, 'La contraseña debe tener al menos 8 caracteres y no superar 128 bytes.')
  }

  return {
    email: normalizedEmail,
    username: normalizedUsername,
    password,
    fullName: normalizedFullName,
  }
}

function readSessionToken(request) {
  const cookieHeader = request.headers.cookie
  if (!cookieHeader) return null

  for (const cookie of cookieHeader.split(';')) {
    const separator = cookie.indexOf('=')
    if (separator < 0 || cookie.slice(0, separator).trim() !== sessionCookieName) continue
    return cookie.slice(separator + 1).trim() || null
  }

  return null
}

function makeUsernameBase(email) {
  const base = email
    .split('@')[0]
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 100)

  return base || 'jugador'
}

export class AuthError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export class Auth {
  constructor({ pool: databasePool, googleAuthClient, googleClientId }) {
    this.pool = databasePool
    this.googleAuthClient = googleAuthClient
    this.googleClientId = googleClientId
    this.secureCookies = process.env.NODE_ENV === 'production'
  }

  setSessionCookie(response, token, maxAgeSeconds = sessionDurationMs / 1000) {
    const attributes = [
      `${sessionCookieName}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSeconds}`,
    ]
    if (this.secureCookies) attributes.push('Secure')
    response.setHeader('Set-Cookie', attributes.join('; '))
  }

  clearSessionCookie(response) {
    this.setSessionCookie(response, '', 0)
  }

  async createSession(userId, response) {
    const token = randomBytes(32).toString('hex')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const expiresAt = new Date(Date.now() + sessionDurationMs)

    await this.pool.query('DELETE FROM public.auth_sessions WHERE expires_at <= NOW()')
    await this.pool.query(
      'INSERT INTO public.auth_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [tokenHash, userId, expiresAt],
    )
    this.setSessionCookie(response, token)
  }

  async getSessionUser(request, response) {
    const token = readSessionToken(request)
    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
      if (token) this.clearSessionCookie(response)
      return null
    }

    const tokenHash = createHash('sha256').update(token).digest('hex')
    const result = await this.pool.query(
      `
        SELECT ${userFields}
        FROM public.auth_sessions AS sessions
        JOIN public.users AS users ON users.id = sessions.user_id
        WHERE sessions.token_hash = $1
          AND sessions.expires_at > NOW()
          AND users.is_active = TRUE
      `,
      [tokenHash],
    )

    if (!result.rows[0]) {
      this.clearSessionCookie(response)
      return null
    }

    return getPublicUser(result.rows[0])
  }

  async isAuthenticated(request, response) {
    return Boolean(await this.getSessionUser(request, response))
  }

  requireAuth() {
    return async (request, response, next) => {
      try {
        const user = await this.getSessionUser(request, response)
        if (!user) {
          response.status(401).json({ error: 'Inicia sesión para continuar.' })
          return
        }

        request.authUser = user
        next()
      } catch (error) {
        next(error)
      }
    }
  }

  requireAdmin() {
    return async (request, response, next) => {
      try {
        const user = await this.getSessionUser(request, response)
        if (!user) {
          response.status(401).json({ error: 'Inicia sesión para continuar.' })
          return
        }
        if (user.role !== 'admin') {
          response.status(403).json({ error: 'No tienes permisos para administrar el catálogo.' })
          return
        }

        request.authUser = user
        next()
      } catch (error) {
        next(error)
      }
    }
  }

  requireCashier() {
    return async (request, response, next) => {
      try {
        const user = await this.getSessionUser(request, response)
        if (!user) {
          response.status(401).json({ error: 'Inicia sesión para continuar.' })
          return
        }
        if (user.role !== 'admin' && user.role !== 'cashier') {
          response.status(403).json({ error: 'Tu cuenta no está autorizada para usar el punto de venta.' })
          return
        }

        request.authUser = user
        next()
      } catch (error) {
        next(error)
      }
    }
  }

  async registerWithEmail(input, response) {
    const registration = validateRegistration(input)
    const passwordHash = await hashPassword(registration.password)
    const result = await this.pool.query(
      `
        INSERT INTO public.users (
          username,
          password,
          full_name,
          role,
          is_active,
          created_at,
          email
        )
        VALUES ($1, $2, $3, 'cliente', TRUE, NOW(), $4)
        ON CONFLICT DO NOTHING
        RETURNING ${userFields}
      `,
      [
        registration.username,
        passwordHash,
        registration.fullName,
        registration.email,
      ],
    )

    if (!result.rows[0]) {
      throw new AuthError(409, 'El correo o nombre de usuario ya está registrado.')
    }

    await this.createSession(result.rows[0].id, response)
    return getPublicUser(result.rows[0])
  }

  async signInWithPassword(input, response) {
    const identifier = typeof input?.identifier === 'string'
      ? input.identifier.trim().toLowerCase()
      : ''
    const password = input?.password

    if (!identifier || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 128) {
      throw new AuthError(400, 'Ingresa tu correo o usuario y contraseña.')
    }

    const result = await this.pool.query(
      `
        SELECT ${userFields}, password, is_active
        FROM public.users
        WHERE LOWER(BTRIM(username)) = $1
          OR (email IS NOT NULL AND LOWER(BTRIM(email)) = $1)
        LIMIT 1
      `,
      [identifier],
    )
    const user = result.rows[0]
    const savedPassword = user?.password
    const verification = savedPassword
      ? await verifyPassword(password, savedPassword)
      : { valid: false, needsUpgrade: false }

    if (!user || !verification.valid) {
      throw new AuthError(401, 'El correo/usuario o la contraseña no son correctos.')
    }

    if (!user.is_active) {
      throw new AuthError(403, 'Esta cuenta está desactivada.')
    }

    if (verification.needsUpgrade) {
      const passwordHash = await hashPassword(password)
      await this.pool.query(
        'UPDATE public.users SET password = $1 WHERE id = $2 AND password = $3',
        [passwordHash, user.id, savedPassword],
      )
    }

    await this.createSession(user.id, response)
    return getPublicUser(user)
  }

  async findUserByGoogleSubject(client, subject) {
    const result = await client.query(
      `
        SELECT ${userFields}, google_sub, is_active
        FROM public.users
        WHERE google_sub = $1
        FOR UPDATE
      `,
      [subject],
    )
    return result.rows[0] || null
  }

  async findUserByEmail(client, email) {
    const result = await client.query(
      `
        SELECT ${userFields}, google_sub, is_active
        FROM public.users
        WHERE email IS NOT NULL AND LOWER(BTRIM(email)) = $1
        FOR UPDATE
      `,
      [email],
    )
    return result.rows[0] || null
  }

  async linkGoogleSubject(client, user, subject) {
    if (user.google_sub && user.google_sub !== subject) {
      throw new AuthError(409, 'Este correo ya está asociado con otra cuenta de Google.')
    }
    if (user.google_sub === subject) return user

    const result = await client.query(
      `
        UPDATE public.users
        SET google_sub = $1
        WHERE id = $2 AND google_sub IS NULL
        RETURNING ${userFields}, google_sub, is_active
      `,
      [subject, user.id],
    )

    if (result.rows[0]) return result.rows[0]

    const refreshed = await client.query(
      `
        SELECT ${userFields}, google_sub, is_active
        FROM public.users
        WHERE id = $1
        FOR UPDATE
      `,
      [user.id],
    )
    if (refreshed.rows[0]?.google_sub === subject) return refreshed.rows[0]

    throw new AuthError(409, 'Este correo ya está asociado con otra cuenta de Google.')
  }

  async findOrCreateGoogleUser(payload) {
    const email = payload.email.trim().toLowerCase()
    const suppliedName = typeof payload.name === 'string' ? payload.name.trim() : ''
    const fullName = (suppliedName || email.split('@')[0]).slice(0, 150)
    const client = await this.pool.connect()
    let user

    try {
      await client.query('BEGIN')
      user = await this.findUserByGoogleSubject(client, payload.sub)

      if (!user) {
        user = await this.findUserByEmail(client, email)
        if (user) {
          user = await this.linkGoogleSubject(client, user, payload.sub)
        }
      }

      if (!user) {
        const usernameBase = makeUsernameBase(email)
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const suffix = attempt === 0 ? '' : String(attempt + 1)
          const candidate = `${usernameBase.slice(0, 100 - suffix.length)}${suffix}`
          const inserted = await client.query(
            `
              INSERT INTO public.users (
                username,
                password,
                full_name,
                role,
                is_active,
                created_at,
                email,
                google_sub
              )
              VALUES ($1, NULL, $2, 'cliente', TRUE, NOW(), $3, $4)
              ON CONFLICT DO NOTHING
              RETURNING ${userFields}, google_sub, is_active
            `,
            [candidate, fullName, email, payload.sub],
          )

          if (inserted.rows[0]) {
            user = inserted.rows[0]
            break
          }

          user = await this.findUserByGoogleSubject(client, payload.sub)
          if (!user) {
            const existingEmail = await this.findUserByEmail(client, email)
            if (existingEmail) {
              user = await this.linkGoogleSubject(client, existingEmail, payload.sub)
            }
          }
          if (user) break
        }
      }

      if (!user) {
        throw new AuthError(409, 'No se pudo crear un nombre de usuario para esta cuenta de Google.')
      }
      if (!user.is_active) {
        throw new AuthError(403, 'Esta cuenta está desactivada.')
      }

      await client.query('COMMIT')
      return getPublicUser(user)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async verifyGoogleCredential(input) {
    if (!this.googleAuthClient) {
      throw new AuthError(503, 'Google no está configurado en el servidor.')
    }

    const credential = input?.credential
    if (typeof credential !== 'string' || credential.length === 0 || credential.length > 10000) {
      throw new AuthError(400, 'No se recibió una credencial válida de Google.')
    }

    let payload
    try {
      const ticket = await this.googleAuthClient.verifyIdToken({
        idToken: credential,
        audience: this.googleClientId,
      })
      payload = ticket.getPayload()
    } catch (error) {
      console.error('Google ID token verification failed:', error.message)
      throw new AuthError(401, 'La credencial de Google no es válida o expiró.')
    }

    if (
      !payload?.sub ||
      typeof payload.email !== 'string' ||
      payload.email_verified !== true ||
      payload.email.length > 254
    ) {
      throw new AuthError(401, 'La cuenta de Google no tiene un correo válido y verificado.')
    }

    return payload
  }

  async signInWithGoogle(input, response) {
    const payload = await this.verifyGoogleCredential(input)
    const linkedUser = await this.pool.query(
      `
        SELECT ${userFields}, is_active
        FROM public.users
        WHERE google_sub = $1
        LIMIT 1
      `,
      [payload.sub],
    )

    if (linkedUser.rows[0]) {
      if (!linkedUser.rows[0].is_active) {
        throw new AuthError(403, 'Esta cuenta está desactivada.')
      }

      const user = getPublicUser(linkedUser.rows[0])
      await this.createSession(user.id, response)
      return { user, requiresConfirmation: false }
    }

    const existingEmail = await this.pool.query(
      `
        SELECT google_sub, is_active
        FROM public.users
        WHERE email IS NOT NULL AND LOWER(BTRIM(email)) = $1
        LIMIT 1
      `,
      [payload.email.trim().toLowerCase()],
    )
    const existingAccount = existingEmail.rows[0]

    if (existingAccount && !existingAccount.is_active) {
      throw new AuthError(403, 'Esta cuenta está desactivada.')
    }
    if (existingAccount?.google_sub && existingAccount.google_sub !== payload.sub) {
      throw new AuthError(409, 'Este correo ya está asociado con otra cuenta de Google.')
    }

    const email = payload.email.trim().toLowerCase()
    const suppliedName = typeof payload.name === 'string' ? payload.name.trim() : ''
    return {
      requiresConfirmation: true,
      action: existingAccount ? 'link' : 'create',
      profile: {
        email,
        fullName: (suppliedName || email.split('@')[0]).slice(0, 150),
      },
    }
  }

  async confirmGoogleSignIn(input, response) {
    const payload = await this.verifyGoogleCredential(input)
    const user = await this.findOrCreateGoogleUser(payload)
    await this.createSession(user.id, response)
    return user
  }

  async signOut(request, response) {
    const token = readSessionToken(request)
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const tokenHash = createHash('sha256').update(token).digest('hex')
      await this.pool.query('DELETE FROM public.auth_sessions WHERE token_hash = $1', [tokenHash])
    }
    this.clearSessionCookie(response)
  }
}
