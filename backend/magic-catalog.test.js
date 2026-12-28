import assert from 'node:assert/strict'
import test from 'node:test'
import { syncMagicCatalog } from './magic-catalog.js'

function makePool({ locked = true, due = true } = {}) {
  const statements = []
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] }
      if (sql.includes('SELECT last_synced_at')) {
        return due ? { rows: [] } : { rows: [{ due: false }] }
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

function scryfallCard(id, price) {
  return {
    id,
    name: `Card ${id}`,
    set: 'tst',
    set_name: 'Test Set',
    collector_number: id,
    rarity: 'rare',
    colors: ['U'],
    color_identity: ['U'],
    keywords: [],
    prices: { usd: '1.25', usd_foil: price },
  }
}

test('catalog sync upserts Scryfall pages and marks successful completion', async () => {
  const pool = makePool()
  const urls = []
  const fetchImplementation = async (url) => {
    urls.push(url)
    const isFirstPage = urls.length === 1
    return new Response(JSON.stringify({
      data: [scryfallCard(isFirstPage ? 'first' : 'second', '2.50')],
      has_more: isFirstPage,
      next_page: isFirstPage ? 'https://api.scryfall.com/cards/search?page=2' : null,
    }))
  }

  const result = await syncMagicCatalog(pool, { fetchImplementation })
  const cardInserts = pool.statements.filter(({ sql }) => sql.includes('INSERT INTO public.magic_cards'))
  const inventoryPriceUpdates = pool.statements.filter(({ sql }) => (
    sql.includes('UPDATE public.magic_inventory AS inventory')
  ))
  const syncStateInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.magic_catalog_sync')
  ))

  assert.deepEqual(result, { status: 'updated', cards: 2, pages: 2 })
  assert.equal(urls.length, 2)
  assert.equal(new URL(urls[0]).searchParams.get('per_page'), '175')
  assert.equal(cardInserts.length, 2)
  assert.equal(inventoryPriceUpdates.length, 2)
  assert.ok(inventoryPriceUpdates[0].sql.includes('foil_price = catalog.foil_price'))
  assert.ok(cardInserts[0].values.includes('2.50'))
  assert.ok(syncStateInsert)
})

test('catalog sync skips a recent successful run', async () => {
  const pool = makePool({ due: false })
  let fetchCount = 0

  const result = await syncMagicCatalog(pool, {
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('Scryfall must not be called.')
    },
  })

  assert.deepEqual(result, { status: 'not-due', cards: 0, pages: 0 })
  assert.equal(fetchCount, 0)
})

test('catalog sync skips when another backend instance holds the lock', async () => {
  const pool = makePool({ locked: false })
  let fetchCount = 0

  const result = await syncMagicCatalog(pool, {
    fetchImplementation: async () => {
      fetchCount += 1
      throw new Error('Scryfall must not be called.')
    },
  })

  assert.deepEqual(result, { status: 'already-running', cards: 0, pages: 0 })
  assert.equal(fetchCount, 0)
})
