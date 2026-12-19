import assert from 'node:assert/strict'
import test from 'node:test'
import { JustTcg } from './justtcg.js'

function apiResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  }
}

test('JustTCG game lookup authenticates on the backend and caches its response', async () => {
  let now = 1000
  let requestCount = 0
  let requestHeaders
  const client = new JustTcg({
    apiKey: 'private-test-key',
    now: () => now,
    fetchImplementation: async (url, options) => {
      requestCount += 1
      assert.equal(url, 'https://api.justtcg.com/v1/games')
      requestHeaders = options.headers
      return apiResponse({
        data: [{
          id: 'magic-the-gathering',
          name: 'Magic: The Gathering',
          sealed_count: 7,
        }],
      })
    },
  })

  const [first, concurrent] = await Promise.all([client.getGames(), client.getGames()])
  assert.deepEqual(first, [{
    id: 'magic-the-gathering',
    name: 'Magic: The Gathering',
    sealedCount: 7,
  }])
  assert.deepEqual(concurrent, first)
  assert.deepEqual(requestHeaders, { 'x-api-key': 'private-test-key' })
  assert.equal(requestCount, 1)

  now += 60 * 60 * 1000 + 1
  await client.getGames()
  assert.equal(requestCount, 2)
})

test('JustTCG rejects a response that is not a game list', async () => {
  const client = new JustTcg({
    apiKey: 'private-test-key',
    fetchImplementation: async () => apiResponse({ data: [{ id: 'missing-name' }] }),
  })

  await assert.rejects(
    client.getGames(),
    (error) => error.status === 502 && /lista de juegos inválida/.test(error.message),
  )
})

test('JustTCG requires a backend API key without exposing it in the error', async () => {
  const client = new JustTcg({ apiKey: '' })
  await assert.rejects(
    client.getGames(),
    (error) => error.status === 503 && /JUSTTCG_API_KEY/.test(error.message),
  )
})
