import assert from 'node:assert/strict'
import test from 'node:test'
import { TcgCsvClient, syncTcgCsvCatalog } from './tcgcsv-catalog.js'

function apiResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => data,
  }
}

function makePool({ locked = true, due = true } = {}) {
  const statements = []
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] }
      if (sql.includes('SELECT last_synced_at')) {
        return due ? { rows: [{ due: true }] } : { rows: [{ due: false }] }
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

test('TCGCSV categories request resolves the Magic category and caches it', async () => {
  let now = 100
  let requestCount = 0
  const client = new TcgCsvClient({
    now: () => now,
    fetchImplementation: async (url, options) => {
      requestCount += 1
      assert.equal(url, 'https://tcgcsv.com/tcgplayer/categories')
      assert.equal(options.headers['User-Agent'], 'TheBaseWeb catalog sync')
      return apiResponse({
        success: true,
        results: [
          { categoryId: 1, displayName: 'Magic: The Gathering' },
          { categoryId: 3, displayName: 'Pokemon' },
        ],
      })
    },
  })

  const first = await client.getCategories()
  await client.getCategories()
  assert.deepEqual(first, [{
    id: '1',
    name: 'Magic: The Gathering',
    numericId: 1,
  }])
  assert.equal(requestCount, 1)

  now += 60 * 60 * 1000 + 1
  await client.getCategories()
  assert.equal(requestCount, 2)
})

test('catalog sync imports sealed records with external images and reference prices only', async () => {
  const pool = makePool()
  const progress = []
  const tcgCsv = {
    async getCategories() {
      return [{ id: '1', name: 'Magic: The Gathering', numericId: 1 }]
    },
    async getGroups() {
      return {
        totalItems: 1,
        results: [{ groupId: 42, name: 'Test Commander Set' }],
      }
    },
    async getProducts() {
      return {
        totalItems: 3,
        results: [
          {
            productId: 1001,
            name: 'Test Commander Deck',
            imageUrl: 'https://tcgplayer-cdn.tcgplayer.com/product/1001_200w.jpg',
            url: 'https://www.tcgplayer.com/product/1001/test-deck',
            modifiedOn: '2026-12-01T10:00:00Z',
            extendedData: [
              { name: 'UPC', value: '123456789012' },
              { name: 'OracleText', value: 'Ready to play<br>out of the box.' },
            ],
          },
          {
            productId: 1002,
            name: 'Card from the set',
            extendedData: [{ name: 'Rarity', value: 'R' }, { name: 'Number', value: '1' }],
          },
          {
            productId: 1003,
            name: 'Deck Box',
            extendedData: [{ name: 'UPC', value: '123456789013' }],
          },
        ],
      }
    },
    async getPrices() {
      return {
        success: true,
        results: [
          { productId: 1001, subTypeName: 'Foil', marketPrice: 40 },
          { productId: 1001, subTypeName: 'Normal', marketPrice: 35.25 },
        ],
      }
    },
  }

  const result = await syncTcgCsvCatalog(pool, {
    tcgCsv,
    onProgress: (item) => progress.push(item),
    now: () => new Date('2026-12-18T12:00:00Z'),
  })
  const productInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.tcg_sealed_catalog')
  ))

  assert.deepEqual(result, { status: 'updated', products: 1, groups: 1 })
  assert.equal(progress[0].groupsProcessed, 1)
  assert.ok(productInsert)
  assert.ok(productInsert.sql.includes('ON CONFLICT (tcg, external_product_id)'))
  assert.equal(productInsert.values[0], '1')
  assert.equal(productInsert.values[2], 1001)
  assert.equal(productInsert.values[8], 'Deck')
  assert.equal(productInsert.values[9], 'Ready to play out of the box.')
  assert.equal(productInsert.values[10], 'https://tcgplayer-cdn.tcgplayer.com/product/1001_200w.jpg')
  assert.equal(productInsert.values[12], '35.25')
})

test('catalog sync skips recent runs and releases the lock', async () => {
  const pool = makePool({ due: false })
  const tcgCsv = {
    async getCategories() {
      throw new Error('The API must not be called for a recent sync.')
    },
  }

  const result = await syncTcgCsvCatalog(pool, { tcgCsv })

  assert.deepEqual(result, { status: 'not-due', products: 0, groups: 0 })
  assert.ok(pool.statements.some(({ sql }) => sql.includes('pg_advisory_unlock')))
})

test('catalog sync skips when another backend holds the advisory lock', async () => {
  const pool = makePool({ locked: false })
  const tcgCsv = {
    async getCategories() {
      throw new Error('The API must not be called while another sync runs.')
    },
  }

  const result = await syncTcgCsvCatalog(pool, { tcgCsv })
  assert.deepEqual(result, { status: 'already-running', products: 0, groups: 0 })
})
