import assert from 'node:assert/strict'
import test from 'node:test'
import { PointOfSale } from './pos.js'

function makePool({
  magicInventoryRows = [],
  accessoryInventoryRows = [],
  balanceMxn = '300.00',
  balanceUsd = '0.00',
  userRole = 'cashier',
} = {}) {
  const statements = []
  const state = {
    registerId: 'register-1',
    isOpen: true,
    balanceMxn,
    balanceUsd,
    salesCount: 0,
    salesTotalMxn: 0,
  }
  const client = {
    async query(sql, values = []) {
      statements.push({ sql, values })
      if (sql.includes('FROM public.cash_register_sessions') && sql.includes('FOR UPDATE')) {
        if (!state.isOpen) return { rows: [] }
        return {
          rows: [{
            id: state.registerId,
            balance_mxn: state.balanceMxn,
            balance_usd: state.balanceUsd,
            opening_mxn: '300.00',
            opening_usd: '0.00',
            opened_at: '2026-12-29T12:00:00.000Z',
          }],
        }
      }
      if (sql.includes('SELECT role FROM public.users')) {
        return { rows: [{ role: userRole }] }
      }
      if (sql.includes('FROM public.magic_inventory')) {
        return { rows: magicInventoryRows }
      }
      if (sql.includes('FROM public.accessories_inventory')) {
        return { rows: accessoryInventoryRows }
      }
      if (sql.includes('SELECT COUNT(*)::int AS sales_count')) {
        return {
          rows: [{
            sales_count: state.salesCount,
            sales_total_mxn: state.salesTotalMxn.toFixed(2),
          }],
        }
      }
      if (sql.includes('FROM public.pos_sale_payments AS payments')) return { rows: [] }
      if (sql.includes('FROM public.cash_register_movements')) return { rows: [] }
      if (sql.includes('INSERT INTO public.pos_sales')) {
        state.salesCount += 1
        state.salesTotalMxn += Number(values[3])
        return {
          rows: [{ ticket_number: String(state.salesCount), created_at: '2026-12-29T12:00:00.000Z' }],
        }
      }
      if (sql.includes('UPDATE public.cash_register_sessions SET balance_mxn = $2')) {
        state.balanceMxn = values[1]
      }
      if (sql.includes('UPDATE public.cash_register_sessions SET balance_usd = $2')) {
        state.balanceUsd = values[1]
      }
      if (sql.includes('SET balance_mxn = $2, balance_usd = $3')) {
        state.balanceMxn = values[1]
        state.balanceUsd = values[2]
      }
      if (sql.includes("SET status = 'closed'")) {
        state.isOpen = false
        return { rows: [{ closed_at: '2026-12-29T18:00:00.000Z' }] }
      }
      return { rows: [], rowCount: 1 }
    },
    release() {},
  }

  return {
    statements,
    state,
    async connect() {
      return client
    },
    async query(sql, values = []) {
      statements.push({ sql, values })
      if (sql.includes('FROM public.cash_register_sessions')) {
        return {
          rows: state.isOpen
            ? [{
              id: state.registerId,
              cashier_user_id: 12,
              status: 'open',
              opening_mxn: '300.00',
              opening_usd: '0.00',
              balance_mxn: state.balanceMxn,
              balance_usd: state.balanceUsd,
              opened_at: '2026-12-29T12:00:00.000Z',
            }]
            : [],
        }
      }
      if (sql.includes('SELECT COUNT(*)::int AS sales_count')) {
        return {
          rows: [{
            sales_count: state.salesCount,
            sales_total_mxn: state.salesTotalMxn.toFixed(2),
          }],
        }
      }
      if (sql.includes('SELECT COUNT(*)::int AS total')) {
        return { rows: [{ total: 0 }] }
      }
      if (sql.includes('FROM inventory')) return { rows: [] }
      if (sql.includes('SELECT payments.method')) return { rows: [] }
      return { rows: [] }
    },
  }
}

test('opening requires exactly MXN $300 and records the initial float', async () => {
  const pool = makePool()
  const pos = new PointOfSale({ pool, payments: {} })
  const user = { id: 12 }

  await assert.rejects(pos.openRegister(user.id, 299), (error) => error.status === 400)
  const result = await pos.openRegister(user.id, 300)

  assert.equal(result.register.balance_mxn, 300)
  assert.equal(result.register.balance_usd, 0)
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes("VALUES ($1, $2, 'opening', 'MXN', 300, 300)")
    && values[1] === user.id
  )))

  const unauthorizedPool = makePool({ userRole: 'cliente' })
  const unauthorizedPos = new PointOfSale({ pool: unauthorizedPool, payments: {} })
  await assert.rejects(unauthorizedPos.openRegister(user.id, 300), (error) => error.status === 403)
})

test('POS sale accepts mixed MXN and USD, keeps currency balances separate, and prices inventory from the database', async () => {
  const pool = makePool({
    magicInventoryRows: [{
      id: '4',
      name: 'Budget card',
      market_price: '0.50',
      foil_price: null,
      foil: false,
      quantity: 3,
    }],
    accessoryInventoryRows: [{
      id: '8',
      name: 'Sleeves',
      sku: 'SLV-1',
      price_mxn: '30.00',
      quantity: 4,
    }],
  })
  const pos = new PointOfSale({
    pool,
    payments: { async getExchangeRate() { return { rate: 20, date: '29/12/2026' } } },
  })

  const receipt = await pos.createSale(
    { id: 12, fullName: 'Cashier' },
    {
      items: [
        { id: 4, type: 'card', quantity: 1 },
        { id: 8, type: 'accessory', quantity: 1 },
      ],
      payments: { cash_mxn: 10, cash_usd: 1, card: 10 },
      cardLastFour: '4821',
      exchangeRateMode: 'banxico',
    },
  )

  assert.equal(receipt.totalMxn, '40.00')
  assert.equal(receipt.changeMxn, '0.00')
  assert.equal(receipt.balanceMxn, '310.00')
  assert.equal(receipt.balanceUsd, '1.00')
  assert.equal(receipt.exchangeRate, 20)
  assert.equal(receipt.cardLastFour, '4821')
  assert.ok(pool.statements.some(({ sql }) => (
    sql.includes('UPDATE public.accessories_inventory')
    && sql.includes('quantity = quantity - $1')
  )))
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('INSERT INTO public.pos_sale_payments')
    && values[1] === 'cash_usd'
    && values[2] === '1.00'
    && values[3] === '20.00'
  )))
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes('card_last_four')
    && values[1] === 'card'
    && values[5] === '4821'
  )))
})

test('card payments require and store exactly four terminal digits', async () => {
  const pool = makePool({
    accessoryInventoryRows: [{
      id: '8',
      name: 'Sleeves',
      sku: 'SLV-1',
      price_mxn: '30.00',
      quantity: 4,
    }],
  })
  const pos = new PointOfSale({ pool, payments: {} })

  await assert.rejects(
    pos.createSale(
      { id: 12, role: 'cashier' },
      {
        items: [{ id: 8, type: 'accessory', quantity: 1 }],
        payments: { card: 30 },
      },
    ),
    (error) => error.status === 400,
  )
  assert.equal(pool.statements.length, 0)
})

test('POS catalog filters TCG categories and includes card numbers in universal search', async () => {
  const pool = makePool()
  const pos = new PointOfSale({ pool, payments: {} })

  await pos.listCatalog({ search: '123', category: 'onepiece' })
  const catalogQueries = pool.statements.filter(({ sql }) => sql.includes('FROM inventory'))

  assert.equal(catalogQueries.length, 2)
  assert.ok(catalogQueries.every(({ sql }) => sql.includes("inventory.tcg_name ILIKE '%one piece%'")))
  assert.ok(catalogQueries.every(({ sql }) => sql.includes('inventory.collector_number ILIKE')))
})

test('sales and reports are scoped to a cashier but visible across cashiers to admins', async () => {
  const pool = makePool()
  const pos = new PointOfSale({ pool, payments: {} })

  await pos.listSales({ id: 12, role: 'cashier' })
  await pos.getReports({ id: 12, role: 'cashier' })
  await pos.listSales({ id: 1, role: 'admin' })

  const salesQueries = pool.statements.filter(({ sql }) => sql.includes('FROM public.pos_sales AS sales'))
  assert.deepEqual(salesQueries[0].values, [false, 12])
  assert.ok(salesQueries[0].sql.includes('card_last_four'))
  assert.deepEqual(salesQueries[1].values, [true, 1])
  const cashierPaymentQuery = pool.statements.find(({ sql }) => (
    sql.includes('FROM public.pos_sale_payments AS payments')
  ))
  assert.deepEqual(cashierPaymentQuery.values, [false, 12])
})

test('POS requires threshold withdrawals before the next sale and leaves the required reserve', async () => {
  const pool = makePool({
    magicInventoryRows: [{
      id: '5',
      name: 'Premium card',
      market_price: '140.00',
      foil_price: null,
      foil: false,
      quantity: 3,
    }],
  })
  const pos = new PointOfSale({
    pool,
    payments: { async getExchangeRate() { return { rate: 20, date: '29/12/2026' } } },
  })
  const user = { id: 12, username: 'cashier' }
  const sale = {
    items: [{ id: 5, type: 'card', quantity: 1 }],
    payments: { cash_mxn: 2800 },
    exchangeRateMode: 'banxico',
  }

  const receipt = await pos.createSale(user, sale)
  assert.equal(receipt.balanceMxn, '3100.00')
  assert.equal(receipt.withdrawalRequired.MXN, true)
  await assert.rejects(pos.createSale(user, sale), (error) => error.status === 409)

  const result = await pos.withdraw(user.id, 'MXN')
  assert.equal(result.register.balance_mxn, 300)
  assert.ok(pool.statements.some(({ sql, values }) => (
    sql.includes("movement_type, currency, amount, balance_after")
    && values[2] === 'withdrawal_mxn'
    && values[4] === '-2800.00'
    && values[5] === '300.00'
  )))
})

test('closing records counted cash and calculates MXN/USD discrepancies', async () => {
  const pool = makePool({ balanceMxn: '320.00', balanceUsd: '1.00' })
  const pos = new PointOfSale({ pool, payments: {} })

  const ticket = await pos.closeRegister(
    { id: 12, fullName: 'Cashier' },
    { countedMxn: 315, countedUsd: 1.5 },
  )

  assert.equal(ticket.expectedMxn, '320.00')
  assert.equal(ticket.differenceMxn, '-5.00')
  assert.equal(ticket.expectedUsd, '1.00')
  assert.equal(ticket.differenceUsd, '0.50')
  assert.equal(pool.state.isOpen, false)
})
