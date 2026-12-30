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

function makePool({
  inventoryRows = [],
  pokemonInventoryRows = [],
  sealedInventoryRows = [],
  accessoryInventoryRows = [],
  orderRows = [],
  orderItemRows = [],
} = {}) {
  const statements = []
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.includes('FROM public.tcg_sealed_inventory')) {
        return { rows: sealedInventoryRows, rowCount: sealedInventoryRows.length }
      }
      if (sql.includes('FROM public.accessories_inventory')) {
        return { rows: accessoryInventoryRows, rowCount: accessoryInventoryRows.length }
      }
      if (sql.includes('FROM public.pokemon_inventory')) {
        return { rows: pokemonInventoryRows, rowCount: pokemonInventoryRows.length }
      }
      if (sql.includes('FROM public.magic_inventory')) {
        return { rows: inventoryRows, rowCount: inventoryRows.length }
      }
      if (sql.includes('FROM public.payment_order_items')) {
        return { rows: orderItemRows, rowCount: orderItemRows.length }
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

test('exchange rate requests share a cached Banxico response for five minutes', async () => {
  let currentTime = new Date('2026-06-17T12:00:00.000Z')
  let fetchCount = 0
  const payments = new Payments({
    pool: {},
    banxicoToken: 'test-banxico-token',
    now: () => currentTime,
    fetchImplementation: async () => {
      fetchCount += 1
      return providerResponse({
        bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
      })
    },
  })

  const [first, concurrent] = await Promise.all([
    payments.getExchangeRate(),
    payments.getExchangeRate(),
  ])
  assert.deepEqual(first, concurrent)
  assert.equal(fetchCount, 1)

  currentTime = new Date(currentTime.getTime() + 5 * 60 * 1000 + 1)
  await payments.getExchangeRate()
  assert.equal(fetchCount, 2)
})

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

test('checkout reserves Pokémon inventory and records its inventory foreign key', async () => {
  const pool = makePool({
    pokemonInventoryRows: [{
      id: '77',
      name: 'Charizard',
      card_name: 'Charizard',
      market_price: '1.25',
      foil_price: null,
      foil: false,
      quantity: 3,
    }],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    banxicoToken: 'test-banxico-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      if (url.includes('banxico.org.mx')) {
        return providerResponse({
          bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
        })
      }
      return providerResponse({
        id: 'preference-pokemon',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/pokemon',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    { items: [{ id: '77', type: 'pokemon', quantity: 2 }] },
  )

  const preference = JSON.parse(providerCalls[1].options.body)
  const orderItemInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.payment_order_items')
  ))
  assert.equal(result.totalUsd, '2.50')
  assert.equal(result.totalMxn, '50.00')
  assert.equal(preference.items[0].title, 'Charizard')
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.pokemon_inventory') && sql.includes('quantity = quantity - $1')
  )))
  assert.ok(orderItemInsert.sql.includes('pokemon_inventory_id'))
  assert.equal(orderItemInsert.values[1], null)
  assert.equal(orderItemInsert.values[2], 77)
  assert.equal(orderItemInsert.values[4], 'pokemon')
})

test('checkout uses the foil price and records the inventory foil flag', async () => {
  const pool = makePool({
    inventoryRows: [{
      id: '42',
      name: 'Foil card',
      card_name: 'Foil card',
      market_price: '10.00',
      foil_price: '15.00',
      foil: true,
      quantity: 3,
    }],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    banxicoToken: 'test-banxico-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      if (url.includes('banxico.org.mx')) {
        return providerResponse({
          bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
        })
      }

      return providerResponse({
        id: 'preference-foil',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/foil',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    { items: [{ id: '42', quantity: 1, market_price: 0.01, foil: false }] },
  )

  const preference = JSON.parse(providerCalls[1].options.body)
  const orderItemInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.payment_order_items')
  ))
  assert.equal(result.totalUsd, '15.00')
  assert.equal(preference.items[0].unit_price, 300)
  assert.equal(orderItemInsert.values[9], true)
})

test('checkout charges and reserves normal and foil inventory as separate offers', async () => {
  const pool = makePool({
    inventoryRows: [
      {
        id: '51',
        name: 'Variant card',
        card_name: 'Variant card',
        market_price: '2.00',
        foil_price: '5.00',
        foil: false,
        quantity: 2,
      },
      {
        id: '52',
        name: 'Variant card',
        card_name: 'Variant card',
        market_price: '2.00',
        foil_price: '5.00',
        foil: true,
        quantity: 1,
      },
    ],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    banxicoToken: 'test-banxico-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      if (url.includes('banxico.org.mx')) {
        return providerResponse({
          bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
        })
      }
      return providerResponse({
        id: 'preference-variants',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/variants',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    {
      items: [
        { id: '51', quantity: 1 },
        { id: '52', quantity: 1 },
      ],
    },
  )

  const preference = JSON.parse(providerCalls[1].options.body)
  const itemInserts = pool.statements.filter(({ sql }) => (
    sql.includes('INSERT INTO public.payment_order_items')
  ))
  const stockUpdates = pool.statements.filter(({ sql }) => (
    sql.includes('UPDATE public.magic_inventory') && sql.includes('quantity = quantity - $1')
  ))

  assert.equal(result.totalUsd, '7.00')
  assert.equal(result.totalMxn, '140.00')
  assert.deepEqual(preference.items.map((item) => item.unit_price), [40, 100])
  assert.deepEqual(itemInserts.map(({ values }) => values[9]), [false, true])
  assert.deepEqual(stockUpdates.map(({ values }) => values[1]), [51, 52])
})

test('checkout charges 10 MXN per unit below 1 USD and converts prices from 1 USD', async () => {
  const pool = makePool({
    inventoryRows: [
      {
        id: '42',
        name: 'Under one dollar',
        card_name: 'Under one dollar',
        market_price: '0.99',
        foil_price: null,
        foil: false,
        quantity: 3,
      },
      {
        id: '43',
        name: 'Exactly one dollar',
        card_name: 'Exactly one dollar',
        market_price: '1.00',
        foil_price: null,
        foil: false,
        quantity: 3,
      },
    ],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    banxicoToken: 'test-banxico-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      if (url.includes('banxico.org.mx')) {
        return providerResponse({
          bmx: { series: [{ datos: [{ dato: '20', fecha: '17/06/2026' }] }] },
        })
      }

      return providerResponse({
        id: 'preference-price-threshold',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/threshold',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    { items: [{ id: '42', quantity: 2 }, { id: '43', quantity: 1 }] },
  )

  const preference = JSON.parse(providerCalls[1].options.body)
  assert.equal(result.totalUsd, '2.98')
  assert.equal(result.totalMxn, '40.00')
  assert.deepEqual(
    preference.items.map((item) => item.unit_price),
    [10, 20],
  )
})

test('checkout rejects a foil item without a foil price instead of using market price', async () => {
  const pool = makePool({
    inventoryRows: [{
      id: '42',
      name: 'Unpriced foil card',
      card_name: 'Unpriced foil card',
      market_price: '10.00',
      foil_price: null,
      foil: true,
      quantity: 3,
    }],
  })
  const payments = new Payments({ pool, accessToken: 'test-access-token' })

  await assert.rejects(
    payments.reserveOrder(
      { id: 7 },
      [{ id: 42, quantity: 1 }],
      { rate: 20, date: '17/06/2026' },
    ),
    (error) => error.status === 409,
  )
  assert.ok(pool.statements.some(({ sql }) => sql === 'ROLLBACK'))
  assert.ok(!pool.statements.some(({ sql }) => sql.includes('INSERT INTO public.payment_orders')))
})

test('checkout prices sealed inventory in its manually configured MXN price and reserves stock', async () => {
  const pool = makePool({
    sealedInventoryRows: [{
      id: '18',
      name: 'Booster Box',
      price_mxn: '1250.00',
      quantity: 4,
    }],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      return providerResponse({
        id: 'preference-sealed',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/sealed',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    { items: [{ id: '18', type: 'sealed', quantity: 2 }] },
  )

  const preference = JSON.parse(providerCalls[0].options.body)
  const orderItemInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.payment_order_items')
  ))
  assert.equal(result.totalMxn, '2500.00')
  assert.equal(result.totalUsd, null)
  assert.equal(result.exchangeRate, null)
  assert.equal(providerCalls.length, 1)
  assert.equal(preference.items[0].id, 'sealed-18')
  assert.equal(preference.items[0].title, 'Booster Box')
  assert.equal(preference.items[0].unit_price, 1250)
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.tcg_sealed_inventory')
    && sql.includes('quantity = quantity - $1')
  )))
  assert.equal(orderItemInsert.values[2], null)
  assert.equal(orderItemInsert.values[3], 18)
  assert.equal(orderItemInsert.values[4], 'sealed')
  assert.equal(orderItemInsert.values[7], null)
  assert.equal(orderItemInsert.values[8], '1250.00')
})

test('expired sealed reservations restore stock to the sealed inventory table', async () => {
  const pool = makePool({
    orderRows: [{ status: 'pending' }],
    orderItemRows: [{
      inventory_type: 'sealed',
      sealed_inventory_id: '18',
      quantity: 2,
    }],
  })
  const payments = new Payments({ pool })

  await payments.releaseOrder('order-123', 'expired')

  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('UPDATE public.tcg_sealed_inventory')
    && sql.includes('quantity = quantity + $1')
    && values[0] === 2
    && values[1] === '18'
  )))
})

test('checkout reserves and records accessory inventory at its MXN price', async () => {
  const pool = makePool({
    accessoryInventoryRows: [{
      id: '31',
      name: 'Sleeves',
      price_mxn: '125.50',
      quantity: 4,
    }],
  })
  const providerCalls = []
  const payments = new Payments({
    pool,
    accessToken: 'test-access-token',
    fetchImplementation: async (url, options) => {
      providerCalls.push({ url, options })
      return providerResponse({
        id: 'preference-accessory',
        sandbox_init_point: 'https://sandbox.mercadopago.com.mx/checkout/accessory',
      })
    },
  })

  const result = await payments.createCheckout(
    { id: 7, email: 'player@example.com' },
    { items: [{ id: '31', type: 'accessory', quantity: 2 }] },
  )

  const preference = JSON.parse(providerCalls[0].options.body)
  const itemInsert = pool.statements.find(({ sql }) => (
    sql.includes('INSERT INTO public.payment_order_items')
  ))
  assert.equal(result.totalMxn, '251.00')
  assert.equal(result.totalUsd, null)
  assert.equal(preference.items[0].id, 'accessory-31')
  assert.equal(preference.items[0].unit_price, 125.5)
  assert.equal(itemInsert.values[3], null)
  assert.equal(itemInsert.values[4], 'accessory')
  assert.equal(itemInsert.values[10], 31)
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.accessories_inventory')
    && sql.includes('quantity = quantity - $1')
  )))
})

test('expired accessory checkout reservations restore accessory stock', async () => {
  const pool = makePool({
    orderRows: [{ status: 'pending' }],
    orderItemRows: [{
      inventory_type: 'accessory',
      accessory_inventory_id: '31',
      quantity: 2,
    }],
  })
  const payments = new Payments({ pool })

  await payments.releaseOrder('order-123', 'expired')

  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('UPDATE public.accessories_inventory')
    && sql.includes('quantity = quantity + $1')
    && values[0] === 2
    && values[1] === '31'
  )))
})

test('expired Pokémon reservations restore stock to the Pokémon inventory table', async () => {
  const pool = makePool({
    orderRows: [{ id: 'order-1' }],
    orderItemRows: [{
      inventory_type: 'pokemon',
      pokemon_inventory_id: '77',
      quantity: 2,
    }],
  })
  const payments = new Payments({ pool })

  await payments.releaseExpiredReservations()

  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('UPDATE public.pokemon_inventory')
    && sql.includes('quantity = quantity + $1')
    && values[0] === 2
    && values[1] === '77'
  )))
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
