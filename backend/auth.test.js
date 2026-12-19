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
