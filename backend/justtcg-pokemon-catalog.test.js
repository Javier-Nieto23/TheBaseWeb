import assert from 'node:assert/strict'
import test from 'node:test'
import { AbstractCardCatalog } from './abstract-card-catalog.js'
import { JustTcgPokemonCatalog } from './justtcg-pokemon-catalog.js'

function makePool({ locked = true, lastSyncedAt = null, lastAttemptAt = null } = {}) {
  const statements = []
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] }
      if (sql.includes('SELECT last_synced_at, last_attempt_at')) {
        return {
          rows: lastSyncedAt || lastAttemptAt
            ? [{ last_synced_at: lastSyncedAt, last_attempt_at: lastAttemptAt }]
            : [],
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

function justTcgPage(data, total, offset) {
  return new Response(JSON.stringify({
    data,
    meta: {
      total,
      limit: 100,
      offset,
      hasMore: offset + data.length < total,
    },
    _metadata: { apiPlan: 'Professional', apiRequestsRemaining: 1000 },
  }))
}

const charizard = {
  id: 'pokemon-base-set-charizard-rare-holo',
  uuid: 'f8c3de3d-1fea-5d7c-a8b0-29f63c4c3454',
  name: 'Charizard',
  game: 'Pokemon',
  set: 'base-set-pokemon',
  set_name: 'Base Set',
  number: '4/102',
  rarity: 'Rare Holo',
  details: 'Stage 2 Pokémon',
  tcgplayerId: '123456',
  mtgjsonId: null,
  scryfallId: null,
  variants: [
    {
      uuid: 'normal-nm',
      condition: 'Near Mint',
      printing: 'Normal',
      price: 120.5,
      priceStatus: 'current',
    },
    {
      uuid: 'foil-nm',
      condition: 'Near Mint',
      printing: 'Holofoil',
      price: 180.25,
      priceStatus: 'current',
    },
    {
      uuid: 'played-normal',
      condition: 'Lightly Played',
      printing: 'Normal',
      price: 99,
      priceStatus: 'current',
    },
  ],
}

test('AbstractCardCatalog cannot be instantiated directly', () => {
  assert.throws(() => new AbstractCardCatalog(), /cannot be instantiated/)
})

test('JustTCG sync authenticates, pages the Pokemon catalog, and maps prices', async () => {
  const pool = makePool()
  const urls = []
  const requests = []
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    ...charizard,
    uuid: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: index === 0 ? charizard.name : `Charizard ${index}`,
  }))
  const blastoise = {
    ...charizard,
    uuid: '713472d9-6a6e-5986-83c1-8a6e63d8db8c',
    name: 'Blastoise',
    variants: [],
  }
  const fetchImplementation = async (url, options) => {
    urls.push(new URL(url))
    requests.push(options)
    return urls.length === 1
      ? justTcgPage(firstPage, 101, 0)
      : justTcgPage([blastoise], 101, 100)
  }
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation,
    waitImplementation: async () => {},
  })

  const result = await catalog.sync()
  const inserts = pool.statements.filter(({ sql }) => sql.includes('INSERT INTO public.pokemon_cards'))

  assert.deepEqual(result, { status: 'updated', cards: 101, pages: 2 })
  assert.equal(urls.length, 2)
  assert.equal(urls[0].origin + urls[0].pathname, 'https://api.justtcg.com/v1/cards')
  assert.equal(urls[0].searchParams.get('game'), 'pokemon')
  assert.equal(urls[0].searchParams.get('limit'), '100')
  assert.equal(urls[0].searchParams.get('include_null_prices'), 'true')
  assert.equal(urls[0].searchParams.get('include_price_history'), 'false')
  assert.equal(urls[1].searchParams.get('offset'), '100')
  assert.equal(requests[0].headers['x-api-key'], 'test-justtcg-api-key')
  assert.equal(inserts.length, 2)
  assert.ok(inserts[0].values.includes(firstPage[0].uuid))
  assert.ok(inserts[0].values.includes(firstPage[0].id))
  assert.ok(inserts[0].values.includes(firstPage[0].game))
  assert.ok(inserts[0].values.includes(firstPage[0].set))
  assert.ok(inserts[0].values.includes(firstPage[0].number))
  assert.ok(inserts[0].values.includes(firstPage[0].tcgplayerId))
  assert.ok(inserts[0].values.includes('120.50'))
  assert.ok(inserts[0].values.includes('180.25'))
  assert.ok(inserts[0].values.includes(JSON.stringify(firstPage[0].variants)))
  assert.ok(inserts[0].sql.includes('ON CONFLICT (game, uuid)'))
  assert.ok(pool.statements.some(({ sql }) => sql.includes('UPDATE public.pokemon_inventory')))
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO public.pokemon_catalog_sync')))
})

test('JustTCG sync refuses to call the API without an API key', async () => {
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: '',
    fetchImplementation: async () => {
      throw new Error('JustTCG must not be called.')
    },
    waitImplementation: async () => {},
  })

  await assert.rejects(catalog.fetchPage(1), /JUSTTCG_API_KEY/)
})

test('JustTCG retries rate limits using Retry-After', async () => {
  const waits = []
  let requestCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async () => {
      requestCount += 1
      return requestCount === 1
        ? new Response('Rate limited', {
          status: 429,
          headers: { 'retry-after': '2' },
        })
        : justTcgPage([], 0, 0)
    },
    waitImplementation: async (milliseconds) => waits.push(milliseconds),
  })

  assert.deepEqual(await catalog.fetchPage(1), { cards: [], totalCount: 0 })
  assert.equal(requestCount, 2)
  assert.deepEqual(waits, [2000])
})

test('JustTCG sync skips when another backend instance holds the lock', async () => {
  const pool = makePool({ locked: false })
  let fetchCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('JustTCG must not be called.')
    },
    waitImplementation: async () => {},
  })

  assert.deepEqual(await catalog.sync(), { status: 'already-running', cards: 0, pages: 0 })
  assert.equal(fetchCount, 0)
})

test('scheduled JustTCG sync skips when a recent attempt exists', async () => {
  const now = Date.now()
  const pool = makePool({
    lastAttemptAt: new Date(now - 60 * 60 * 1000).toISOString(),
  })
  let fetchCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('JustTCG must not be called.')
    },
  })

  assert.deepEqual(
    await catalog.syncIfDue({ now, intervalMs: 24 * 60 * 60 * 1000 }),
    { status: 'not-due', cards: 0, pages: 0 },
  )
  assert.equal(fetchCount, 0)
})

test('scheduled JustTCG sync records its attempt and imports when due', async () => {
  const pool = makePool()
  let fetchCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async () => {
      fetchCount += 1
      return justTcgPage([], 0, 0)
    },
  })

  const result = await catalog.syncIfDue()

  assert.deepEqual(result, { status: 'updated', cards: 0, pages: 1 })
  assert.equal(fetchCount, 1)
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('INSERT INTO public.pokemon_catalog_sync')
      && sql.includes('last_attempt_at')
  )))
})
