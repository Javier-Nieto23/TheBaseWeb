import assert from 'node:assert/strict'
import test from 'node:test'
import { AbstractCardCatalog } from './abstract-card-catalog.js'
import { ApiTcgPokemonCatalog } from './apitcg-pokemon-catalog.js'

function makePool({
  locked = true,
  lastSyncedAt = null,
  lastAttemptAt = null,
  syncMode = null,
  nextCursor = 0,
  syncUpdatedSince = null,
} = {}) {
  const statements = []
  let syncState = lastSyncedAt || lastAttemptAt || syncMode
    ? {
      last_synced_at: lastSyncedAt,
      last_attempt_at: lastAttemptAt,
      card_count: 0,
      page_count: 0,
      sync_mode: syncMode || (lastSyncedAt ? 'incremental' : 'initial'),
      next_offset: nextCursor,
      sync_total: null,
      sync_updated_since: syncUpdatedSince,
      sync_cycle_started_at: null,
    }
    : null
  const client = {
    async query(sql, values = []) {
      statements.push({ sql, values })
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] }
      if (sql.includes('SELECT last_synced_at, last_attempt_at')) {
        return { rows: syncState ? [syncState] : [] }
      }
      if (sql.includes('FROM public.pokemon_catalog_sync') && sql.includes('FOR UPDATE')) {
        return { rows: syncState ? [syncState] : [] }
      }
      if (sql.includes('INSERT INTO public.pokemon_catalog_sync')) {
        syncState = syncState || {
          last_synced_at: null,
          last_attempt_at: null,
          card_count: 0,
          page_count: 0,
          sync_mode: 'initial',
          next_offset: 0,
          sync_total: null,
          sync_updated_since: null,
          sync_cycle_started_at: null,
        }
        syncState.last_attempt_at = new Date().toISOString()
      }
      if (sql.includes('UPDATE public.pokemon_catalog_sync')) {
        if (sql.includes('sync_updated_since = $1')) {
          syncState.sync_updated_since = values[0]
          syncState.sync_cycle_started_at = new Date().toISOString()
          syncState.next_offset = 0
          return { rows: [{ sync_cycle_started_at: syncState.sync_cycle_started_at }] }
        } else if (sql.includes('SET last_synced_at = CASE')) {
          syncState.last_synced_at = new Date().toISOString()
          syncState.sync_mode = 'incremental'
          syncState.next_offset = 0
          syncState.sync_total = null
          syncState.sync_updated_since = null
          syncState.sync_cycle_started_at = null
          syncState.card_count = values[1]
          syncState.page_count += 1
        } else {
          syncState.sync_mode = values[0]
          syncState.next_offset = values[1]
          syncState.sync_total = null
          syncState.sync_updated_since = values[2]
          syncState.sync_cycle_started_at = values[3]
          syncState.card_count = values[4]
          syncState.page_count += 1
        }
      }
      return { rows: [], rowCount: 1 }
    },
    release() {},
  }
  return {
    statements,
    async connect() {
      return client
    },
  }
}

function apiTcgPage(data) {
  return new Response(JSON.stringify({ success: true, data, total: null }))
}

function apiTcgCard(id, overrides = {}) {
  return {
    _id: id,
    type: 'card',
    name: `Pokémon ${id}`,
    tcg: { _id: 'pokemon', name: 'Pokémon' },
    set: { _id: 'pokemon-base-set', name: 'Base Set' },
    code: `${id}/102`,
    images: [{
      small: 'https://images.example/card-small.jpg',
      medium: 'https://images.example/card-medium.jpg',
      large: 'https://images.example/card-large.jpg',
    }],
    attributes: { Number: `${id}/102`, Rarity: 'Rare' },
    markets: {
      tcgplayer: {
        id: String(100000 + id),
        prices: { market: 0.18 },
        printings: [
          { subTypeName: 'Normal', prices: { market: 0.18 } },
          { subTypeName: 'Reverse Holofoil', prices: { market: 0.3 } },
        ],
      },
    },
    alias: { en: `Pokémon ${id}`, es: `Pokémon ${id}` },
    ...overrides,
  }
}

test('AbstractCardCatalog cannot be instantiated directly', () => {
  assert.throws(() => new AbstractCardCatalog(), /cannot be instantiated/)
})

test('API TCG sync authenticates, pages cards by cursor, and maps catalog data', async () => {
  const pool = makePool()
  const urls = []
  const requests = []
  const firstPage = Array.from({ length: 100 }, (_, index) => apiTcgCard(index + 1))
  const fetchImplementation = async (url, options) => {
    urls.push(new URL(url))
    requests.push(options)
    if (urls.length === 1) return apiTcgPage(firstPage)
    if (urls.length === 2) return apiTcgPage([apiTcgCard(101)])
    return apiTcgPage([])
  }
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation,
    waitImplementation: async () => {},
  })

  const result = await catalog.sync()
  const inserts = pool.statements.filter(({ sql }) => sql.includes('INSERT INTO public.pokemon_cards'))
  const mappedCard = catalog.mapCard(apiTcgCard(77))

  assert.deepEqual(result, {
    status: 'updated',
    cards: 101,
    pages: 3,
    totalCount: null,
    nextCursor: 0,
    mode: 'initial',
  })
  assert.equal(urls.length, 3)
  assert.equal(urls[0].origin + urls[0].pathname, 'https://api.apitcg.com/api/products')
  assert.equal(urls[0].searchParams.get('tcg'), 'pokemon')
  assert.equal(urls[0].searchParams.get('type'), 'card')
  assert.equal(urls[0].searchParams.get('sortBy'), '_id')
  assert.equal(urls[0].searchParams.get('sortOrder'), 'asc')
  assert.equal(urls[0].searchParams.get('limit'), '100')
  assert.equal(urls[0].searchParams.get('afterId'), '0')
  assert.equal(urls[1].searchParams.get('afterId'), '100')
  assert.equal(urls[2].searchParams.get('afterId'), '101')
  assert.equal(requests[0].headers['x-api-key'], 'test-apitcg-api-key')
  assert.equal(inserts.length, 2)
  assert.ok(inserts[0].values.includes('apitcg-1'))
  assert.ok(inserts[0].values.includes('https://images.example/card-large.jpg'))
  assert.ok(inserts[0].values.includes('0.18'))
  assert.ok(inserts[0].values.includes('0.30'))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.pokemon_inventory') && sql.includes('LOWER(inventory.game)')
  )))
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO public.pokemon_catalog_sync')))
  assert.equal(mappedCard[0], 'pokemon')
  assert.equal(mappedCard[1], 'apitcg-77')
  assert.equal(mappedCard[2], '77')
  assert.equal(mappedCard[4], 'pokemon-base-set')
  assert.equal(mappedCard[6], '77/102')
  assert.equal(mappedCard[7], '100077')
  assert.equal(mappedCard[8], 'https://images.example/card-large.jpg')
  assert.equal(mappedCard[11], 'Rare')
  assert.equal(JSON.parse(mappedCard[12]).attributes.Number, '77/102')
  assert.equal(JSON.parse(mappedCard[13]).length, 2)
  assert.equal(mappedCard[14], '0.18')
  assert.equal(mappedCard[15], '0.30')
})

test('API TCG refuses to call the API without an API key', async () => {
  const catalog = new ApiTcgPokemonCatalog({
    pool: makePool(),
    apiKey: '',
    fetchImplementation: async () => {
      throw new Error('API TCG must not be called.')
    },
    waitImplementation: async () => {},
  })

  await assert.rejects(catalog.fetchPage(), /APITCG_API_KEY/)
})

test('API TCG retries rate limits using Retry-After', async () => {
  const waits = []
  let requestCount = 0
  const catalog = new ApiTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async () => {
      requestCount += 1
      return requestCount === 1
        ? new Response('Rate limited', {
          status: 429,
          headers: { 'retry-after': '2' },
        })
        : apiTcgPage([])
    },
    waitImplementation: async (milliseconds) => waits.push(milliseconds),
  })

  assert.deepEqual(await catalog.fetchPage(), { cards: [] })
  assert.equal(requestCount, 2)
  assert.deepEqual(waits, [2000])
})

test('API TCG sync skips when another backend instance holds the lock', async () => {
  const pool = makePool({ locked: false })
  let fetchCount = 0
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('API TCG must not be called.')
    },
  })

  assert.deepEqual(await catalog.sync(), { status: 'already-running', cards: 0, pages: 0 })
  assert.equal(fetchCount, 0)
})

test('scheduled API TCG sync skips when a recent attempt exists', async () => {
  const now = Date.now()
  const pool = makePool({
    lastAttemptAt: new Date(now - 60 * 60 * 1000).toISOString(),
  })
  let fetchCount = 0
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('API TCG must not be called.')
    },
  })

  assert.deepEqual(
    await catalog.syncIfDue({ now, intervalMs: 24 * 60 * 60 * 1000 }),
    { status: 'not-due', cards: 0, pages: 0 },
  )
  assert.equal(fetchCount, 0)
})

test('scheduled API TCG sync records its attempt and imports when due', async () => {
  const pool = makePool()
  let fetchCount = 0
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      return apiTcgPage([])
    },
  })

  const result = await catalog.syncIfDue()

  assert.deepEqual(result, {
    status: 'updated',
    cards: 0,
    pages: 1,
    totalCount: null,
    nextCursor: 0,
    mode: 'initial',
  })
  assert.equal(fetchCount, 1)
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('INSERT INTO public.pokemon_catalog_sync')
      && sql.includes('last_attempt_at')
  )))
})

test('API TCG imports resume from the saved cursor across bounded batches', async () => {
  const pool = makePool()
  const cursors = []
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async (url) => {
      const cursor = Number(new URL(url).searchParams.get('afterId'))
      cursors.push(cursor)
      if (cursor === 0) return apiTcgPage([apiTcgCard(10), apiTcgCard(20)])
      if (cursor === 20) return apiTcgPage([apiTcgCard(30)])
      return apiTcgPage([])
    },
    waitImplementation: async () => {},
  })

  const firstBatch = await catalog.sync({ pagesPerRun: 1 })
  const secondBatch = await catalog.sync({ pagesPerRun: 1 })
  const finalBatch = await catalog.sync({ pagesPerRun: 1 })

  assert.equal(firstBatch.status, 'partial')
  assert.equal(firstBatch.nextCursor, 20)
  assert.equal(secondBatch.status, 'partial')
  assert.equal(secondBatch.nextCursor, 30)
  assert.equal(finalBatch.status, 'updated')
  assert.deepEqual(cursors, [0, 20, 30])
})

test('daily incremental API TCG sync filters by updatedSince', async () => {
  const pool = makePool({
    lastSyncedAt: '2026-12-21T12:00:00.000Z',
    syncMode: 'incremental',
  })
  let requestedUpdatedSince
  const catalog = new ApiTcgPokemonCatalog({
    pool,
    apiKey: 'test-apitcg-api-key',
    fetchImplementation: async (url) => {
      requestedUpdatedSince = new URL(url).searchParams.get('updatedSince')
      return apiTcgPage([])
    },
  })

  const result = await catalog.sync({ pagesPerRun: 1 })

  assert.equal(requestedUpdatedSince, '2026-12-21T12:00:00.000Z')
  assert.equal(result.status, 'updated')
  assert.equal(result.mode, 'incremental')
})
