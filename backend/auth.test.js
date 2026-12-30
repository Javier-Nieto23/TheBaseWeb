import assert from 'node:assert/strict'
import test from 'node:test'
import { Auth } from './auth.js'

async function runAdminMiddleware(user) {
  const auth = new Auth({ pool: {} })
  auth.getSessionUser = async () => user
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
  let nextCalled = false
  await auth.requireAdmin()({}, response, () => {
    nextCalled = true
  })
  return { response, nextCalled }
}

test('admin middleware denies an authenticated customer', async () => {
  const { response, nextCalled } = await runAdminMiddleware({ id: 4, role: 'cliente' })
  assert.equal(response.statusCode, 403)
  assert.equal(nextCalled, false)
})

test('admin middleware allows an administrator and attaches the session user', async () => {
  const user = { id: 5, role: 'admin' }
  const auth = new Auth({ pool: {} })
  auth.getSessionUser = async () => user
  const request = {}
  await auth.requireAdmin()(request, {}, () => {})
  assert.deepEqual(request.authUser, user)
})

test('cashier middleware allows cashier and administrator accounts only', async () => {
  for (const user of [{ id: 8, role: 'cashier' }, { id: 9, role: 'admin' }]) {
    const auth = new Auth({ pool: {} })
    auth.getSessionUser = async () => user
    const request = {}
    await auth.requireCashier()(request, {}, () => {})
    assert.deepEqual(request.authUser, user)
  }

  const { response, nextCalled } = await runCashierMiddleware({ id: 10, role: 'cliente' })
  assert.equal(response.statusCode, 403)
  assert.equal(nextCalled, false)
})

test('production session cookies are secure and same-site', () => {
  const originalNodeEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'

  try {
    const auth = new Auth({ pool: {} })
    let cookie
    auth.setSessionCookie({ setHeader: (_name, value) => { cookie = value } }, 'session-token')

    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Lax/)
    assert.match(cookie, /Secure/)
    assert.doesNotMatch(cookie, /SameSite=None/)
  } finally {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV
    } else {
      process.env.NODE_ENV = originalNodeEnv
    }
  }
})

async function runCashierMiddleware(user) {
  const auth = new Auth({ pool: {} })
  auth.getSessionUser = async () => user
  const response = {
    statusCode: null,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json() {},
  }
  let nextCalled = false
  await auth.requireCashier()({}, response, () => {
    nextCalled = true
  })
  return { response, nextCalled }
}

test('email registration stores a password hash and accepts it at sign-in', async () => {
  const input = {
    email: 'player@example.com',
    username: 'player',
    password: 'secure-password-123',
    fullName: 'Test Player',
  }
  const user = {
    id: 6,
    username: input.username,
    fullName: input.fullName,
    email: input.email,
    role: 'cliente',
  }
  let storedPassword
  const pool = {
    async query(sql, parameters = []) {
      if (sql.includes('INSERT INTO public.users')) {
        storedPassword = parameters[1]
        return { rows: [user] }
      }
      if (sql.includes('FROM public.users') && sql.includes('password, is_active')) {
        return {
          rows: [{ ...user, password: storedPassword, is_active: true }],
        }
      }
      return { rows: [] }
    },
  }
  const auth = new Auth({ pool })
  const response = { setHeader() {} }

  const registeredUser = await auth.registerWithEmail(input, response)

  assert.match(storedPassword, /^\$scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
  assert.notEqual(storedPassword, input.password)
  assert.deepEqual(registeredUser, user)

  const signedInUser = await auth.signInWithPassword(
    { identifier: input.email, password: input.password },
    response,
  )
  assert.deepEqual(signedInUser, user)
})
