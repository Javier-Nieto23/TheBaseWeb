import assert from 'node:assert/strict'
import test from 'node:test'
import { AbstractCardCatalog } from './abstract-card-catalog.js'
import { JustTcgPokemonCatalog } from './justtcg-pokemon-catalog.js'

function makePool({
  locked = true,
  lastSyncedAt = null,
  lastAttemptAt = null,
  syncMode = null,
  nextOffset = 0,
  syncTotal = null,
  syncUpdatedAfter = null,
  legacyCatalogRows = [],
} = {}) {
  const statements = []
  let syncState = lastSyncedAt || lastAttemptAt || syncMode
    ? {
      last_synced_at: lastSyncedAt,
      last_attempt_at: lastAttemptAt,
      card_count: 0,
      page_count: 0,
      sync_mode: syncMode || (lastSyncedAt ? 'incremental' : 'initial'),
      next_offset: nextOffset,
      sync_total: syncTotal,
      sync_updated_after: syncUpdatedAfter,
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
      if (sql.includes('FROM public.pokemon_cards') && sql.includes('tcgplayer_id AS')) {
        return { rows: legacyCatalogRows }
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
          sync_updated_after: null,
          sync_cycle_started_at: null,
        }
        syncState.last_attempt_at = new Date().toISOString()
      }
      if (sql.includes('UPDATE public.pokemon_catalog_sync')) {
        if (sql.includes('sync_updated_after = $1')) {
          syncState.sync_updated_after = values[0]
          syncState.sync_cycle_started_at = new Date().toISOString()
          syncState.next_offset = 0
          syncState.sync_total = null
          return { rows: [{ sync_cycle_started_at: syncState.sync_cycle_started_at }] }
        } else if (sql.includes('SET last_synced_at = CASE')) {
          syncState.last_synced_at = new Date().toISOString()
          syncState.sync_mode = 'incremental'
          syncState.next_offset = 0
          syncState.sync_total = null
          syncState.sync_updated_after = null
          syncState.sync_cycle_started_at = null
          syncState.card_count = values[1]
          syncState.page_count += 1
        } else {
          syncState.sync_mode = values[0]
          syncState.next_offset = values[1]
          syncState.sync_total = values[2]
          syncState.sync_updated_after = values[3]
          syncState.sync_cycle_started_at = values[4]
          syncState.card_count = values[2]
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

function gamesResponse(games = [{ id: 'pokemon-tcg', name: 'Pokémon TCG' }]) {
  return new Response(JSON.stringify({ data: games }))
}

function cardsResponse(data, total, offset) {
  return new Response(JSON.stringify({
    data,
    meta: {
      total,
      limit: 20,
      offset,
      hasMore: offset + data.length < total,
    },
    _metadata: { apiPlan: 'Free', apiRequestsRemaining: 999 },
  }))
}

function pokemonCard(index, overrides = {}) {
  return {
    id: `pokemon-base-set-card-${index}`,
    uuid: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Pokémon ${index}`,
    game: 'Pokemon',
    set: 'base-set-pokemon',
    set_name: 'Base Set',
    number: `${index}/102`,
    rarity: 'Rare Holo',
    details: 'Stage 2 Pokémon',
    tcgplayerId: String(100000 + index),
    mtgjsonId: null,
    scryfallId: null,
    variants: [
      {
        uuid: `normal-${index}`,
        condition: 'Near Mint',
        printing: 'Normal',
        price: 120.5,
        priceStatus: 'current',
      },
      {
        uuid: `foil-${index}`,
        condition: 'Near Mint',
        printing: 'Holofoil',
        price: 180.25,
        priceStatus: 'current',
      },
      {
        uuid: `played-${index}`,
        condition: 'Lightly Played',
        printing: 'Normal',
        price: 99,
        priceStatus: 'current',
      },
    ],
    ...overrides,
  }
}

test('AbstractCardCatalog cannot be instantiated directly', () => {
  assert.throws(() => new AbstractCardCatalog(), /cannot be instantiated/)
})

test('JustTCG lists games first, then imports only Pokémon cards and maps prices', async () => {
  const pool = makePool()
  const urls = []
  const requests = []
  const firstPage = Array.from({ length: 20 }, (_, index) => pokemonCard(index + 1))
  const fetchImplementation = async (url, options) => {
    urls.push(new URL(url))
    requests.push(options)
    if (urls.length === 1) return gamesResponse()
    return urls.length === 2
      ? cardsResponse(firstPage, 21, 0)
      : cardsResponse([pokemonCard(21)], 21, 20)
  }
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation,
    waitImplementation: async () => {},
  })

  const result = await catalog.sync()
  const inserts = pool.statements.filter(({ sql }) => sql.includes('INSERT INTO public.pokemon_cards'))
  const mappedCard = catalog.mapCard(pokemonCard(77))

  assert.deepEqual(result, {
    status: 'updated',
    cards: 21,
    pages: 2,
    totalCount: 21,
    nextOffset: 0,
    mode: 'initial',
  })
  assert.equal(urls.length, 3)
  assert.equal(urls[0].origin + urls[0].pathname, 'https://api.justtcg.com/v1/games')
  assert.equal(urls[0].search, '')
  assert.equal(urls[1].origin + urls[1].pathname, 'https://api.justtcg.com/v1/cards')
  assert.equal(urls[1].searchParams.get('game'), 'pokemon-tcg')
  assert.equal(urls[1].searchParams.get('limit'), '20')
  assert.equal(urls[1].searchParams.get('include_null_prices'), 'true')
  assert.equal(urls[1].searchParams.get('include_price_history'), 'false')
  assert.equal(urls[2].searchParams.get('offset'), '20')
  assert.ok(requests.every(({ headers }) => headers['x-api-key'] === 'test-justtcg-api-key'))
  assert.equal(inserts.length, 2)
  assert.ok(inserts[0].values.includes('00000000-0000-4000-8000-000000000001'))
  assert.ok(inserts[0].values.includes('pokemon'))
  assert.ok(inserts[0].values.includes('pokemon-base-set-card-1'))
  assert.ok(inserts[0].values.includes('base-set-pokemon'))
  assert.ok(inserts[0].values.includes('100001'))
  assert.ok(inserts[0].values.includes('120.50'))
  assert.ok(inserts[0].values.includes('180.25'))
  assert.ok(inserts[0].values.includes(JSON.stringify(firstPage[0].variants)))
  assert.ok(inserts[0].sql.includes('ON CONFLICT (game, uuid)'))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.pokemon_cards')
      && sql.includes("tcgplayer_id || '_200w.jpg'")
  )))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.pokemon_inventory AS inventory')
      && sql.includes('catalog.image_url')
  )))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('market_price = catalog.market_price')
      && sql.includes('foil_price = catalog.foil_price')
  )))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.pokemon_inventory')
      && sql.includes('catalog_matches')
      && sql.includes('inventory_matches USING (tcgplayer_id, foil)')
  )))
  assert.ok(pool.statements.some(({ sql }) => sql.includes("DELETE FROM public.pokemon_cards AS stale")))
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('INSERT INTO public.pokemon_catalog_sync')
      && values.includes('justtcg-pokemon-v2')
  )))
  assert.equal(mappedCard[0], 'pokemon')
  assert.equal(mappedCard[1], pokemonCard(77).uuid)
  assert.equal(mappedCard[2], pokemonCard(77).id)
  assert.equal(mappedCard[4], 'base-set-pokemon')
  assert.equal(mappedCard[6], '77/102')
  assert.equal(mappedCard[7], '100077')
  assert.equal(mappedCard[8], 'https://tcgplayer-cdn.tcgplayer.com/product/100077_200w.jpg')
  assert.equal(
    catalog.mapCard(pokemonCard(78, { tcgplayerId: 'not-a-product-id' }))[8],
    null,
  )
  assert.equal(mappedCard[11], 'Rare Holo')
  assert.equal(mappedCard[12], 'Stage 2 Pokémon')
  assert.equal(JSON.parse(mappedCard[13]).length, 3)
  assert.equal(mappedCard[14], '120.50')
  assert.equal(mappedCard[15], '180.25')
})

test('JustTCG routes sealed Pokémon products to the sealed catalog, not pokemon_cards', async () => {
  const pool = makePool()
  const card = pokemonCard(1)
  const products = [
    pokemonCard(2, {
      name: 'Flareon VMAX Premium Collection',
      set_name: 'Miscellaneous Cards & Products',
      number: null,
      rarity: null,
    }),
    pokemonCard(3, {
      name: 'Divergent Powers Tin [Set of 3]',
      set_name: 'Miscellaneous Cards & Products',
      number: null,
      rarity: null,
    }),
    pokemonCard(4, {
      name: 'Crown Zenith Premium Figure Collection',
      set_name: 'Miscellaneous Cards & Products',
      number: null,
      rarity: null,
    }),
  ]
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => (
      new URL(url).pathname.endsWith('/games')
        ? gamesResponse()
        : cardsResponse([card, ...products], 4, 0)
    ),
    waitImplementation: async () => {},
  })

  await catalog.sync()
  const cardInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.pokemon_cards')
  ))
  const sealedInserts = pool.statements.filter(({ sql }) => (
    sql.includes('INSERT INTO public.tcg_sealed_catalog')
  ))

  assert.ok(cardInsert.values.includes(card.uuid))
  for (const product of products) {
    assert.ok(!cardInsert.values.includes(product.uuid))
  }
  assert.equal(sealedInserts.length, 3)
  assert.ok(sealedInserts.every(({ values }) => values.includes('pokemon')))
  assert.ok(sealedInserts.some(({ values }) => values.includes('Tin')))
  assert.ok(sealedInserts.every(({ sql }) => sql.includes('external_product_id')))
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('DELETE FROM public.pokemon_cards AS catalog')
      && sql.includes('NOT EXISTS')
      && sql.includes('public.pokemon_inventory')
  )))
})

test('JustTCG moves previously imported sealed products out of pokemon_cards', async () => {
  const product = pokemonCard(9, {
    name: 'Pikachu & Eevee Poké Ball Collection',
    set_name: 'Miscellaneous Cards & Products',
    number: null,
    rarity: null,
  })
  const pool = makePool({
    legacyCatalogRows: [{
      uuid: product.uuid,
      id: product.id,
      name: product.name,
      game: product.game,
      set: product.set,
      set_name: product.set_name,
      number: product.number,
      tcgplayerId: product.tcgplayerId,
      image_url: null,
      rarity: null,
      details: product.details,
      market_price: null,
      variants: product.variants,
    }],
  })
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => (
      new URL(url).pathname.endsWith('/games')
        ? gamesResponse()
        : cardsResponse([], 0, 0)
    ),
    waitImplementation: async () => {},
  })

  await catalog.sync()

  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('FROM public.pokemon_cards')
      && sql.toLowerCase().includes('miscellaneous cards & products')
  )))
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('INSERT INTO public.tcg_sealed_catalog') && values.includes(product.name)
  )))
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('DELETE FROM public.pokemon_cards AS catalog')
      && values.some((value) => Array.isArray(value) && value.includes(product.uuid))
  )))
})

test('JustTCG refuses to call the API without an API key', async () => {
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: '',
    fetchImplementation: async () => {
      throw new Error('JustTCG must not be called.')
    },
  })

  await assert.rejects(catalog.fetchPage(0), /JUSTTCG_API_KEY/)
})

test('JustTCG retries the games request using Retry-After', async () => {
  const waits = []
  let requestCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      requestCount += 1
      if (requestCount === 1) {
        return new Response('Rate limited', {
          status: 429,
          headers: { 'retry-after': '2' },
        })
      }
      return new URL(url).pathname.endsWith('/games')
        ? gamesResponse()
        : cardsResponse([], 0, 0)
    },
    waitImplementation: async (milliseconds) => waits.push(milliseconds),
  })

  assert.deepEqual(await catalog.fetchPage(0), {
    cards: [],
    totalCount: 0,
    hasMore: false,
  })
  assert.equal(requestCount, 3)
  assert.deepEqual(waits, [2000])
})

test('JustTCG includes the final rate-limit response body in the sync error', async () => {
  let requestCount = 0
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async () => {
      requestCount += 1
      return new Response('EXCESSIVE_FREE_TIER_USAGE', { status: 429 })
    },
    waitImplementation: async () => {},
  })

  await assert.rejects(catalog.fetchPage(0), /EXCESSIVE_FREE_TIER_USAGE/)
  assert.equal(requestCount, 5)
})

test('JustTCG stops before requesting cards when the games list has no Pokémon entry', async () => {
  const urls = []
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      urls.push(new URL(url))
      return gamesResponse([{ id: 'magic-the-gathering', name: 'Magic: The Gathering' }])
    },
  })

  await assert.rejects(catalog.fetchPage(0), /did not identify one Pokémon game/)
  assert.equal(urls.length, 1)
  assert.equal(urls[0].pathname, '/v1/games')
})

test('JustTCG prefers the exact Pokémon game ID when the games list has related entries', async () => {
  const urls = []
  const catalog = new JustTcgPokemonCatalog({
    pool: makePool(),
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      const parsed = new URL(url)
      urls.push(parsed)
      return parsed.pathname.endsWith('/games')
        ? gamesResponse([
          { id: 'pokemon-tcg', name: 'Pokémon Trading Card Game' },
          { id: 'pokemon-pocket', name: 'Pokémon Pocket' },
          { id: 'pokemon', name: 'Pokémon' },
        ])
        : cardsResponse([], 0, 0)
    },
  })

  await catalog.fetchPage(0)

  assert.equal(urls[1].searchParams.get('game'), 'pokemon')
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
  const urls = []
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      urls.push(new URL(url))
      return urls.length === 1 ? gamesResponse() : cardsResponse([], 0, 0)
    },
  })

  const result = await catalog.syncIfDue()

  assert.deepEqual(result, {
    status: 'updated',
    cards: 0,
    pages: 1,
    totalCount: 0,
    nextOffset: 0,
    mode: 'initial',
  })
  assert.equal(urls[0].pathname, '/v1/games')
  assert.equal(urls[1].pathname, '/v1/cards')
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('INSERT INTO public.pokemon_catalog_sync')
      && sql.includes('last_attempt_at')
  )))
})

test('JustTCG imports resume from the saved offset across bounded batches', async () => {
  const pool = makePool()
  const offsets = []
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/games')) return gamesResponse()
      const offset = Number(parsed.searchParams.get('offset'))
      offsets.push(offset)
      const data = offset < 40
        ? Array.from({ length: 20 }, (_, index) => pokemonCard(offset + index + 1))
        : [pokemonCard(41)]
      return cardsResponse(data, 41, offset)
    },
    waitImplementation: async () => {},
  })

  const firstBatch = await catalog.sync({ pagesPerRun: 1 })
  const secondBatch = await catalog.sync({ pagesPerRun: 1 })
  const finalBatch = await catalog.sync({ pagesPerRun: 1 })

  assert.equal(firstBatch.status, 'partial')
  assert.equal(firstBatch.nextOffset, 20)
  assert.equal(secondBatch.status, 'partial')
  assert.equal(secondBatch.nextOffset, 40)
  assert.equal(finalBatch.status, 'updated')
  assert.deepEqual(offsets, [0, 20, 40])
})

test('daily incremental JustTCG sync filters by updated_after', async () => {
  const pool = makePool({
    lastSyncedAt: '2026-12-21T12:00:00.000Z',
    syncMode: 'incremental',
  })
  let requestedUpdatedAfter
  const catalog = new JustTcgPokemonCatalog({
    pool,
    apiKey: 'test-justtcg-api-key',
    fetchImplementation: async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/games')) return gamesResponse()
      requestedUpdatedAfter = parsed.searchParams.get('updated_after')
      return cardsResponse([], 0, 0)
    },
  })

  const result = await catalog.sync({ pagesPerRun: 1 })

  assert.equal(requestedUpdatedAfter, String(
    Math.floor(new Date('2026-12-21T12:00:00.000Z').getTime() / 1000) - 1,
  ))
  assert.equal(result.status, 'updated')
  assert.equal(result.mode, 'incremental')
})
