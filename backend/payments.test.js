import assert from 'node:assert/strict'
import test from 'node:test'
import { Payments } from './payments.js'

function providerResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  }
}

function makePool({ inventoryRows = [], orderRows = [] } = {}) {
  const statements = []
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.includes('FROM public.magic_inventory')) {
        return { rows: inventoryRows, rowCount: inventoryRows.length }
      }
      if (sql.includes('FROM public.payment_orders') && sql.includes('FOR UPDATE')) {
        return { rows: orderRows, rowCount: orderRows.length }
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
    async query(sql, values) {
      statements.push({ sql, values })
      return { rows: [], rowCount: 1 }
    },
  }
}

test('checkout prices string inventory IDs from the database and converts to MXN', async () => {
  const pool = makePool({
    inventoryRows: [{
      id: '42',
      name: 'Database card name',
      card_name: 'Database card name',
      market_price: '10.00',
      quantity: 3,
    }],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    banxicoToken: 'test-banxico-token',
    now: () => new Date('2026-06-17T12:00:00.000Z'),
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      if (url.includes('banxico.org.mx')) {
        return providerResponse({
          bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
        })
      }

      return providerResponse({
        id: 'preference-123',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/123',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    {
      items: [{
        id: '42',
        quantity: 2,
        market_price: 0.01,
        name: 'Untrusted client name',
      }],
    },
  )

  const preference = JSON.parse(providerCalls[1].options.body)
  assert.equal(result.totalUsd, '20.00')
  assert.equal(result.totalMxn, '400.00')
  assert.equal(result.exchangeRate, 20)
  assert.equal(preference.items[0].title, 'Database card name')
  assert.equal(preference.items[0].unit_price, 200)
  assert.equal(preference.items[0].currency_id, 'MXN')
  assert.equal(preference.items[0].quantity, 2)
  assert.ok(pool.statements.some(({ sql }) => sql.includes('quantity = quantity - $1')))
  assert.ok(pool.statements.some(({ sql }) => sql.includes('SET preference_id = $1')))
})

test('approved Mercado Pago notification marks a valid pending order paid', async () => {
  const orderId = 'c052c76c-8a7a-4f4a-9c2a-a631424fa001'
  const pool = makePool({
    orderRows: [{
      id: orderId,
      status: 'pending',
      payment_id: null,
      total_mxn: '400.00',
      currency: 'MXN',
      expires_at: new Date('2026-06-17T12:30:00.000Z'),
    }],
  })
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    now: () => new Date('2026-06-17T12:01:00.000Z'),
    fetchImplementation: async () => providerResponse({
      id: 987,
      status: 'approved',
      external_reference: orderId,
      transaction_amount: 400,
      currency_id: 'MXN',
    }),
  })

  const result = await payments.processWebhook({
    query: { type: 'payment', 'data.id': '987' },
    body: {},
    get: () => '',
  })

  assert.deepEqual(result, { processed: true })
  assert.ok(pool.statements.some(({ sql }) => sql.includes("SET status = 'paid'")))
})

test('checkout fails explicitly when Mercado Pago is not configured', async () => {
  const payments = new Payments({
    pool: {},
    accessToken: '',
    fetchImplementation: async () => {
      throw new Error('Provider must not be called.')
    },
  })

  await assert.rejects(
    payments.createCheckout({ id: 7 }, { items: [{ id: '42', quantity: 1 }] }),
    (error) => error.status === 503 && /MERCADOPAGO_ACCESS_TOKEN/.test(error.message),
  )
})
