import { randomUUID } from 'node:crypto'
import { convertUsdPriceToMxnCents, fromCents, toCents } from './pricing.js'
import { getSearchTermGroups } from '../shared/product-search.js'

const registerThresholds = {
  MXN: { threshold: 300000, reserve: 30000 },
  USD: { threshold: 5000, reserve: 1500 },
}

const allowedInventoryTypes = new Set(['card', 'pokemon', 'sealed', 'accessory'])
const allowedPaymentMethods = ['cash_mxn', 'cash_usd', 'card', 'transfer']
const catalogCategories = new Set(['all', 'pokemon', 'magic', 'onepiece', 'gundam', 'other'])

export class PosError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function readCents(value, label, { allowZero = false } = {}) {
  if (allowZero && (value === undefined || value === null || value === '')) return 0
  const cents = toCents(value)
  if (cents === null || (!allowZero && cents === 0)) {
    throw new PosError(400, `${label} debe ser una cantidad válida${allowZero ? ' no negativa' : ' mayor que cero'}.`)
  }
  return cents
}

function parseItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    throw new PosError(400, 'La venta debe incluir entre 1 y 100 productos.')
  }

  const mergedItems = new Map()
  for (const item of items) {
    const id = typeof item?.id === 'number'
      ? item.id
      : typeof item?.id === 'string' && /^\d+$/.test(item.id)
        ? Number(item.id)
        : NaN
    if (
      !Number.isSafeInteger(id)
      || id < 1
      || !allowedInventoryTypes.has(item?.type)
      || !Number.isSafeInteger(item?.quantity)
      || item.quantity < 1
    ) {
      throw new PosError(400, 'La venta contiene productos o cantidades inválidas.')
    }

    const key = `${item.type}:${id}`
    const quantity = (mergedItems.get(key)?.quantity || 0) + item.quantity
    if (!Number.isSafeInteger(quantity)) {
      throw new PosError(400, 'La cantidad de un producto excede el límite permitido.')
    }
    mergedItems.set(key, { id, type: item.type, quantity })
  }

  return [...mergedItems.values()]
}

function parsePayments(input) {
  const payments = Object.fromEntries(allowedPaymentMethods.map((method) => [
    method,
    readCents(input?.[method], `El pago ${method}`, { allowZero: true }),
  ]))
  if (!allowedPaymentMethods.some((method) => payments[method] > 0)) {
    throw new PosError(400, 'Registra al menos una forma de pago.')
  }
  return payments
}

function createCatalogCte() {
  return `
    WITH inventory AS (
      SELECT
        id,
        'card'::text AS inventory_type,
        COALESCE(card_name, name) AS name,
        set_name,
        type_line AS product_type,
        oracle_text AS description,
        COALESCE(image_normal_url, image_url) AS image_url,
        image_small_url,
        tcg AS tcg_name,
        NULL::text AS sku,
        collector_number,
        COALESCE(barcode, external_id)::text AS barcode,
        CASE WHEN foil THEN foil_price ELSE market_price END AS price_usd,
        NULL::numeric AS price_mxn,
        foil,
        quantity
      FROM public.magic_inventory
      WHERE quantity > 0
        AND CASE WHEN foil THEN foil_price ELSE market_price END IS NOT NULL
      UNION ALL
      SELECT
        id,
        'pokemon'::text,
        name,
        set_name,
        rarity,
        details,
        image_url,
        NULL::text,
        game,
        NULL::text,
        number,
        COALESCE(barcode, card_id)::text,
        CASE WHEN foil THEN foil_price ELSE market_price END,
        NULL::numeric,
        foil,
        quantity
      FROM public.pokemon_inventory
      WHERE quantity > 0
        AND CASE WHEN foil THEN foil_price ELSE market_price END IS NOT NULL
      UNION ALL
      SELECT
        inventory.id,
        'sealed'::text,
        catalog.name,
        catalog.set_name,
        catalog.product_type,
        catalog.description,
        catalog.image_url,
        NULL::text,
        catalog.tcg_name,
        NULL::text,
        NULL::text,
        COALESCE(inventory.barcode, external_product_id::text),
        NULL::numeric,
        inventory.price_mxn,
        FALSE,
        inventory.quantity
      FROM public.tcg_sealed_inventory AS inventory
      JOIN public.tcg_sealed_catalog AS catalog ON catalog.id = inventory.catalog_id
      WHERE inventory.quantity > 0
      UNION ALL
      SELECT
        id,
        'accessory'::text,
        name,
        NULL::text,
        'Accesorio'::text,
        description,
        image_url,
        NULL::text,
        'Accesorios'::text,
        COALESCE(barcode, sku),
        NULL::text,
        sku,
        NULL::numeric,
        price_mxn,
        FALSE,
        quantity
      FROM public.accessories_inventory
      WHERE active = TRUE AND quantity > 0
    )
  `
}

function buildSearchWhere(search, queryParameters) {
  const groups = getSearchTermGroups(search)
  return groups.map((group) => {
    const terms = group.map((term) => {
      queryParameters.push(`%${term}%`)
      return `$${queryParameters.length}`
    })
    const columns = [
      'name',
      'set_name',
      'product_type',
      'description',
      'tcg_name',
      'sku',
      'collector_number',
      'barcode',
    ]
    const conditions = columns.flatMap((column) => (
      terms.map((term) => `inventory.${column} ILIKE ${term}`)
    ))
    return `(${conditions.join(' OR ')})`
  }).join(' AND ')
}

function buildCategoryFilter(category) {
  const expressions = {
    pokemon: "inventory.tcg_name ILIKE '%pokemon%'",
    magic: "inventory.tcg_name ILIKE '%magic%'",
    onepiece: "inventory.tcg_name ILIKE '%one piece%' OR inventory.tcg_name ILIKE '%onepiece%'",
    gundam: "inventory.tcg_name ILIKE '%gundam%'",
    other: `NOT (
      inventory.tcg_name ILIKE '%pokemon%'
      OR inventory.tcg_name ILIKE '%magic%'
      OR inventory.tcg_name ILIKE '%one piece%'
      OR inventory.tcg_name ILIKE '%onepiece%'
      OR inventory.tcg_name ILIKE '%gundam%'
    )`,
  }
  return expressions[category] || ''
}

function asNumber(value) {
  return Number(value || 0)
}

function getWithdrawalRequirements(balanceMxn, balanceUsd) {
  return {
    MXN: balanceMxn >= registerThresholds.MXN.threshold / 100,
    USD: balanceUsd >= registerThresholds.USD.threshold / 100,
  }
}

export class PointOfSale {
  constructor({ pool, payments, now = () => new Date() }) {
    this.pool = pool
    this.payments = payments
    this.now = now
  }

  async getExchangeRate() {
    return this.payments.getExchangeRate()
  }

  async getRegister(userId) {
    const result = await this.pool.query(
      `
        SELECT id, cashier_user_id, status, opening_mxn, opening_usd,
          balance_mxn, balance_usd, opened_at
        FROM public.cash_register_sessions
        WHERE cashier_user_id = $1 AND status = 'open'
      `,
      [userId],
    )
    const register = result.rows[0]
    if (!register) return { register: null }

    const [salesResult, paymentResult] = await Promise.all([
      this.pool.query(
        `
          SELECT COUNT(*)::int AS sales_count,
            COALESCE(SUM(total_mxn), 0)::text AS sales_total_mxn
          FROM public.pos_sales
          WHERE register_id = $1
        `,
        [register.id],
      ),
      this.pool.query(
        `
          SELECT payments.method, COALESCE(SUM(payments.amount), 0)::text AS amount,
            COALESCE(SUM(payments.amount_mxn), 0)::text AS amount_mxn
          FROM public.pos_sale_payments AS payments
          JOIN public.pos_sales AS sales ON sales.id = payments.sale_id
          WHERE sales.register_id = $1
          GROUP BY payments.method
        `,
        [register.id],
      ),
    ])
    const balanceMxn = asNumber(register.balance_mxn)
    const balanceUsd = asNumber(register.balance_usd)
    const paymentTotals = Object.fromEntries(paymentResult.rows.map((row) => [
      row.method,
      { amount: asNumber(row.amount), amountMxn: asNumber(row.amount_mxn) },
    ]))

    return {
      register: {
        ...register,
        opening_mxn: asNumber(register.opening_mxn),
        opening_usd: asNumber(register.opening_usd),
        balance_mxn: balanceMxn,
        balance_usd: balanceUsd,
        sales_count: salesResult.rows[0].sales_count,
        sales_total_mxn: asNumber(salesResult.rows[0].sales_total_mxn),
        payments: paymentTotals,
        withdrawal_required: getWithdrawalRequirements(balanceMxn, balanceUsd),
      },
    }
  }

  async openRegister(userId, openingMxn) {
    if (readCents(openingMxn, 'El fondo inicial') !== registerThresholds.MXN.reserve) {
      throw new PosError(400, 'La apertura de caja requiere exactamente MXN $300.00.')
    }

    const client = await this.pool.connect()
    const registerId = randomUUID()
    try {
      await client.query('BEGIN')
      const cashierResult = await client.query(
        'SELECT role FROM public.users WHERE id = $1 FOR UPDATE',
        [userId],
      )
      if (!['admin', 'cashier'].includes(cashierResult.rows[0]?.role)) {
        throw new PosError(403, 'Solo una cuenta autorizada puede abrir la caja.')
      }
      await client.query(
        `
          INSERT INTO public.cash_register_sessions (id, cashier_user_id)
          VALUES ($1, $2)
        `,
        [registerId, userId],
      )
      await client.query(
        `
          INSERT INTO public.cash_register_movements (
            register_id, cashier_user_id, movement_type, currency, amount, balance_after
          )
          VALUES ($1, $2, 'opening', 'MXN', 300, 300)
        `,
        [registerId, userId],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (error.code === '23505') {
        throw new PosError(409, 'Ya tienes una caja abierta.')
      }
      throw error
    } finally {
      client.release()
    }

    return this.getRegister(userId)
  }

  async listCatalog({ page = 1, limit = 24, search = '', category = 'all' } = {}) {
    if (
      !Number.isSafeInteger(page) || page < 1 || page > 10000
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 48
      || typeof search !== 'string' || search.length > 100
      || !catalogCategories.has(category)
    ) {
      throw new PosError(400, 'La página, el límite o la búsqueda no son válidos.')
    }

    const queryParameters = []
    const searchConditions = buildSearchWhere(search, queryParameters)
    const filters = []
    if (searchConditions) filters.push(`(${searchConditions})`)
    const categoryFilter = buildCategoryFilter(category)
    if (categoryFilter) filters.push(`(${categoryFilter})`)
    const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
    const limitParameter = queryParameters.length + 1
    const offsetParameter = queryParameters.length + 2
    const offset = (page - 1) * limit
    const cte = createCatalogCte()
    const [countResult, productsResult] = await Promise.all([
      this.pool.query(
        `${cte}
          SELECT COUNT(*)::int AS total
          FROM inventory
          ${whereClause}
        `,
        queryParameters,
      ),
      this.pool.query(
        `${cte}
          SELECT *
          FROM inventory
          ${whereClause}
          ORDER BY inventory.inventory_type, inventory.name, inventory.id
          LIMIT $${limitParameter}
          OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])

    return {
      items: productsResult.rows,
      total: countResult.rows[0].total,
      page,
      limit,
    }
  }

  async listSales(user) {
    const isAdmin = user.role === 'admin'
    const result = await this.pool.query(
      `
        SELECT sales.id, sales.ticket_number, sales.total_mxn::text AS total_mxn,
          sales.change_mxn::text AS change_mxn, sales.created_at,
          users.full_name AS cashier,
          COALESCE(items.lines, '[]'::json) AS items,
          COALESCE(payments.tenders, '[]'::json) AS payments
        FROM public.pos_sales AS sales
        JOIN public.users AS users ON users.id = sales.cashier_user_id
        LEFT JOIN LATERAL (
          SELECT json_agg(json_build_object(
            'title', sale_items.title,
            'quantity', sale_items.quantity,
            'unit_price_mxn', sale_items.unit_price_mxn::text,
            'foil', sale_items.foil
          ) ORDER BY sale_items.id) AS lines
          FROM public.pos_sale_items AS sale_items
          WHERE sale_items.sale_id = sales.id
        ) AS items ON TRUE
        LEFT JOIN LATERAL (
          SELECT json_agg(json_build_object(
            'method', sale_payments.method,
            'amount', sale_payments.amount::text,
            'amount_mxn', sale_payments.amount_mxn::text,
            'card_last_four', sale_payments.card_last_four
          ) ORDER BY sale_payments.id) AS tenders
          FROM public.pos_sale_payments AS sale_payments
          WHERE sale_payments.sale_id = sales.id
        ) AS payments ON TRUE
        WHERE $1::boolean OR sales.cashier_user_id = $2
        ORDER BY sales.created_at DESC
        LIMIT 100
      `,
      [isAdmin, user.id],
    )
    return result.rows
  }

  async getReports(user) {
    const isAdmin = user.role === 'admin'
    const [salesResult, paymentsResult] = await Promise.all([
      this.pool.query(
        `
          SELECT COUNT(*)::int AS sales_count,
            COALESCE(SUM(total_mxn), 0)::text AS sales_total_mxn,
            COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS today_sales_count,
            COALESCE(SUM(total_mxn) FILTER (WHERE created_at >= CURRENT_DATE), 0)::text
              AS today_sales_total_mxn
          FROM public.pos_sales
          WHERE $1::boolean OR cashier_user_id = $2
        `,
        [isAdmin, user.id],
      ),
      this.pool.query(
        `
          SELECT payments.method, COALESCE(SUM(payments.amount_mxn), 0)::text AS amount_mxn
          FROM public.pos_sale_payments AS payments
          JOIN public.pos_sales AS sales ON sales.id = payments.sale_id
          WHERE $1::boolean OR sales.cashier_user_id = $2
          GROUP BY payments.method
        `,
        [isAdmin, user.id],
      ),
    ])
    return {
      ...salesResult.rows[0],
      payments: Object.fromEntries(paymentsResult.rows.map((row) => [
        row.method,
        asNumber(row.amount_mxn),
      ])),
    }
  }

  async withdraw(userId, currency) {
    const rule = registerThresholds[currency]
    if (!rule) throw new PosError(400, 'Selecciona una moneda válida para el retiro.')

    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `
          SELECT id, balance_mxn, balance_usd
          FROM public.cash_register_sessions
          WHERE cashier_user_id = $1 AND status = 'open'
          FOR UPDATE
        `,
        [userId],
      )
      const register = result.rows[0]
      if (!register) throw new PosError(409, 'Abre tu caja antes de registrar retiros.')

      const balanceCents = readCents(
        currency === 'MXN' ? register.balance_mxn : register.balance_usd,
        'El saldo de caja',
        { allowZero: true },
      )
      if (balanceCents < rule.threshold) {
        throw new PosError(409, `El retiro de ${currency} aún no es necesario.`)
      }

      const withdrawalCents = balanceCents - rule.reserve
      const nextBalanceCents = rule.reserve
      const balanceColumn = currency === 'MXN' ? 'balance_mxn' : 'balance_usd'
      await client.query(
        `UPDATE public.cash_register_sessions SET ${balanceColumn} = $2 WHERE id = $1`,
        [register.id, fromCents(nextBalanceCents)],
      )
      await client.query(
        `
          INSERT INTO public.cash_register_movements (
            register_id, cashier_user_id, movement_type, currency, amount, balance_after
          )
          VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [
          register.id,
          userId,
          currency === 'MXN' ? 'withdrawal_mxn' : 'withdrawal_usd',
          currency,
          fromCents(-withdrawalCents),
          fromCents(nextBalanceCents),
        ],
      )
      await client.query('COMMIT')
      return this.getRegister(userId)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async createSale(user, input) {
    const items = parseItems(input?.items)
    const tender = parsePayments(input?.payments)
    const cardLastFour = tender.card > 0 ? input?.cardLastFour : null
    if (
      tender.card > 0
      && (typeof cardLastFour !== 'string' || !/^\d{4}$/.test(cardLastFour))
    ) {
      throw new PosError(400, 'Ingresa los últimos cuatro dígitos del comprobante de la terminal.')
    }
    const rateMode = input?.exchangeRateMode || 'banxico'
    if (rateMode !== 'banxico' && rateMode !== 'manual') {
      throw new PosError(400, 'Selecciona un tipo de cambio válido.')
    }
    const hasSingles = items.some((item) => item.type === 'card' || item.type === 'pokemon')
    const needsRate = hasSingles || tender.cash_usd > 0
    let exchangeRate = null
    let exchangeRateDate = null

    if (needsRate && rateMode === 'banxico') {
      const currentRate = await this.payments.getExchangeRate()
      exchangeRate = currentRate.rate
      exchangeRateDate = currentRate.date
    } else if (needsRate) {
      exchangeRate = Number(input?.manualExchangeRate)
      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0 || exchangeRate > 100000) {
        throw new PosError(400, 'Ingresa un tipo de cambio manual válido.')
      }
    }

    const idsByType = Object.fromEntries([...allowedInventoryTypes].map((type) => [
      type,
      items.filter((item) => item.type === type).map((item) => item.id),
    ]))
    const client = await this.pool.connect()
    let ticket

    try {
      await client.query('BEGIN')
      const registerResult = await client.query(
        `
          SELECT id, balance_mxn, balance_usd
          FROM public.cash_register_sessions
          WHERE cashier_user_id = $1 AND status = 'open'
          FOR UPDATE
        `,
        [user.id],
      )
      const register = registerResult.rows[0]
      if (!register) throw new PosError(409, 'Abre tu caja e ingresa el fondo antes de vender.')

      const balanceMxn = readCents(register.balance_mxn, 'El saldo MXN', { allowZero: true })
      const balanceUsd = readCents(register.balance_usd, 'El saldo USD', { allowZero: true })
      const requiredWithdrawals = getWithdrawalRequirements(balanceMxn / 100, balanceUsd / 100)
      if (requiredWithdrawals.MXN || requiredWithdrawals.USD) {
        throw new PosError(409, 'Registra los retiros de caja pendientes antes de realizar otra venta.')
      }

      const inventoryQueries = {
        card: [
          `
            SELECT id, COALESCE(card_name, name) AS name,
              market_price::text AS market_price, foil_price::text AS foil_price,
              foil, quantity
            FROM public.magic_inventory
            WHERE id = ANY($1::bigint[])
            ORDER BY id
            FOR UPDATE
          `,
          idsByType.card,
        ],
        pokemon: [
          `
            SELECT id, name, market_price::text AS market_price,
              foil_price::text AS foil_price, foil, quantity
            FROM public.pokemon_inventory
            WHERE id = ANY($1::bigint[])
            ORDER BY id
            FOR UPDATE
          `,
          idsByType.pokemon,
        ],
        sealed: [
          `
            SELECT inventory.id, catalog.name, inventory.price_mxn::text AS price_mxn,
              inventory.quantity
            FROM public.tcg_sealed_inventory AS inventory
            JOIN public.tcg_sealed_catalog AS catalog ON catalog.id = inventory.catalog_id
            WHERE inventory.id = ANY($1::bigint[])
            ORDER BY inventory.id
            FOR UPDATE OF inventory
          `,
          idsByType.sealed,
        ],
        accessory: [
          `
            SELECT id, name, sku, price_mxn::text AS price_mxn, quantity
            FROM public.accessories_inventory
            WHERE id = ANY($1::bigint[]) AND active = TRUE
            ORDER BY id
            FOR UPDATE
          `,
          idsByType.accessory,
        ],
      }
      const inventoryResults = await Promise.all(
        Object.entries(inventoryQueries).map(async ([type, [sql, ids]]) => [
          type,
          ids.length ? await client.query(sql, [ids]) : { rows: [] },
        ]),
      )
      const inventoryByKey = new Map(inventoryResults.flatMap(([type, result]) => (
        result.rows.map((row) => [`${type}:${Number(row.id)}`, row])
      )))
      if (inventoryByKey.size !== items.length) {
        throw new PosError(409, 'Uno o más productos ya no están disponibles.')
      }

      const saleItems = []
      let totalCents = 0
      for (const requestedItem of items) {
        const stockItem = inventoryByKey.get(`${requestedItem.type}:${requestedItem.id}`)
        const isSingle = requestedItem.type === 'card' || requestedItem.type === 'pokemon'
        const unitUsdCents = isSingle
          ? toCents(stockItem.foil ? stockItem.foil_price : stockItem.market_price)
          : null
        const unitMxnCents = isSingle
          ? convertUsdPriceToMxnCents(
            stockItem.foil ? stockItem.foil_price : stockItem.market_price,
            exchangeRate,
          )
          : toCents(stockItem.price_mxn)
        if (
          !Number.isSafeInteger(stockItem.quantity)
          || stockItem.quantity < requestedItem.quantity
          || unitMxnCents === null
          || unitMxnCents < 1
        ) {
          throw new PosError(409, 'El precio o las existencias de un producto cambiaron. Actualiza la venta.')
        }
        const lineTotal = unitMxnCents * requestedItem.quantity
        if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(totalCents + lineTotal)) {
          throw new PosError(400, 'El total de la venta excede el límite permitido.')
        }
        totalCents += lineTotal
        saleItems.push({
          ...requestedItem,
          title: stockItem.name.slice(0, 255),
          foil: isSingle && stockItem.foil === true,
          unitUsdCents,
          unitMxnCents,
        })
      }

      const nonCashCents = tender.card + tender.transfer
      if (nonCashCents > totalCents) {
        throw new PosError(400, 'Los pagos con tarjeta y transferencia no pueden exceder el total de la venta.')
      }
      const usdTenderMxnCents = tender.cash_usd > 0
        ? Math.round(tender.cash_usd * exchangeRate)
        : 0
      const cashTotalCents = tender.cash_mxn + usdTenderMxnCents
      const remainingCashCents = totalCents - nonCashCents
      if (cashTotalCents < remainingCashCents) {
        throw new PosError(400, 'El pago recibido no cubre el total de la venta.')
      }
      const changeCents = cashTotalCents - remainingCashCents
      if (balanceMxn + tender.cash_mxn < changeCents) {
        throw new PosError(409, 'No hay suficiente fondo MXN para entregar el cambio.')
      }
      const nextBalanceMxnCents = balanceMxn + tender.cash_mxn - changeCents
      const nextBalanceUsdCents = balanceUsd + tender.cash_usd
      if (
        !Number.isSafeInteger(nextBalanceMxnCents)
        || !Number.isSafeInteger(nextBalanceUsdCents)
      ) {
        throw new PosError(400, 'El saldo de caja excede el límite permitido.')
      }

      const saleId = randomUUID()
      const saleResult = await client.query(
        `
          INSERT INTO public.pos_sales (
            id, register_id, cashier_user_id, total_mxn, change_mxn,
            exchange_rate, exchange_rate_source
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING ticket_number, created_at
        `,
        [
          saleId,
          register.id,
          user.id,
          fromCents(totalCents),
          fromCents(changeCents),
          needsRate ? exchangeRate.toFixed(6) : null,
          needsRate ? rateMode : null,
        ],
      )

      for (const item of saleItems) {
        const inventoryIds = {
          card: item.type === 'card' ? item.id : null,
          pokemon: item.type === 'pokemon' ? item.id : null,
          sealed: item.type === 'sealed' ? item.id : null,
          accessory: item.type === 'accessory' ? item.id : null,
        }
        const inventoryTable = {
          card: 'magic_inventory',
          pokemon: 'pokemon_inventory',
          sealed: 'tcg_sealed_inventory',
          accessory: 'accessories_inventory',
        }[item.type]
        await client.query(
          `UPDATE public.${inventoryTable}
            SET quantity = quantity - $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2`,
          [item.quantity, item.id],
        )
        await client.query(
          `
            INSERT INTO public.pos_sale_items (
              sale_id, inventory_type, inventory_id, pokemon_inventory_id,
              sealed_inventory_id, accessory_inventory_id, title, quantity,
              unit_price_usd, unit_price_mxn, foil
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          `,
          [
            saleId,
            item.type,
            inventoryIds.card,
            inventoryIds.pokemon,
            inventoryIds.sealed,
            inventoryIds.accessory,
            item.title,
            item.quantity,
            item.unitUsdCents === null ? null : fromCents(item.unitUsdCents),
            fromCents(item.unitMxnCents),
            item.foil,
          ],
        )
      }

      for (const method of allowedPaymentMethods) {
        if (tender[method] === 0) continue
        const amountMxnCents = method === 'cash_usd'
          ? usdTenderMxnCents
          : tender[method]
        await client.query(
          `
            INSERT INTO public.pos_sale_payments (
              sale_id, method, amount, amount_mxn, exchange_rate, card_last_four
            )
            VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [
            saleId,
            method,
            fromCents(tender[method]),
            fromCents(amountMxnCents),
            method === 'cash_usd' ? exchangeRate.toFixed(6) : null,
            method === 'card' ? cardLastFour : null,
          ],
        )
      }

      if (tender.cash_mxn > 0) {
        await client.query(
          `
            INSERT INTO public.cash_register_movements (
              register_id, cashier_user_id, sale_id, movement_type, currency, amount, balance_after
            )
            VALUES ($1, $2, $3, 'cash_mxn_in', 'MXN', $4, $5)
          `,
          [
            register.id,
            user.id,
            saleId,
            fromCents(tender.cash_mxn),
            fromCents(balanceMxn + tender.cash_mxn),
          ],
        )
      }
      if (tender.cash_usd > 0) {
        await client.query(
          `
            INSERT INTO public.cash_register_movements (
              register_id, cashier_user_id, sale_id, movement_type, currency, amount, balance_after
            )
            VALUES ($1, $2, $3, 'cash_usd_in', 'USD', $4, $5)
          `,
          [
            register.id,
            user.id,
            saleId,
            fromCents(tender.cash_usd),
            fromCents(nextBalanceUsdCents),
          ],
        )
      }
      if (changeCents > 0) {
        await client.query(
          `
            INSERT INTO public.cash_register_movements (
              register_id, cashier_user_id, sale_id, movement_type, currency, amount, balance_after
            )
            VALUES ($1, $2, $3, 'change_mxn_out', 'MXN', $4, $5)
          `,
          [
            register.id,
            user.id,
            saleId,
            fromCents(-changeCents),
            fromCents(nextBalanceMxnCents),
          ],
        )
      }
      await client.query(
        `
          UPDATE public.cash_register_sessions
          SET balance_mxn = $2, balance_usd = $3
          WHERE id = $1
        `,
        [register.id, fromCents(nextBalanceMxnCents), fromCents(nextBalanceUsdCents)],
      )
      await client.query('COMMIT')

      ticket = {
        id: saleId,
        ticketNumber: saleResult.rows[0].ticket_number,
        cashier: user.fullName || user.username,
        items: saleItems.map((item) => ({
          type: item.type,
          title: item.title,
          quantity: item.quantity,
          foil: item.foil,
          unitPriceMxn: fromCents(item.unitMxnCents),
          totalMxn: fromCents(item.unitMxnCents * item.quantity),
        })),
        payments: Object.fromEntries(allowedPaymentMethods.map((method) => [
          method,
          fromCents(tender[method]),
        ])),
        cardLastFour: tender.card > 0 ? cardLastFour : null,
        totalMxn: fromCents(totalCents),
        changeMxn: fromCents(changeCents),
        exchangeRate: needsRate ? exchangeRate : null,
        exchangeRateDate,
        exchangeRateSource: needsRate ? rateMode : null,
        createdAt: saleResult.rows[0].created_at,
        balanceMxn: fromCents(nextBalanceMxnCents),
        balanceUsd: fromCents(nextBalanceUsdCents),
        withdrawalRequired: getWithdrawalRequirements(
          nextBalanceMxnCents / 100,
          nextBalanceUsdCents / 100,
        ),
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    return ticket
  }

  async closeRegister(user, input) {
    const countedMxn = readCents(input?.countedMxn, 'El conteo MXN', { allowZero: true })
    const countedUsd = readCents(input?.countedUsd, 'El conteo USD', { allowZero: true })
    const client = await this.pool.connect()
    let closingTicket
    try {
      await client.query('BEGIN')
      const registerResult = await client.query(
        `
          SELECT id, opening_mxn, opening_usd, balance_mxn, balance_usd, opened_at
          FROM public.cash_register_sessions
          WHERE cashier_user_id = $1 AND status = 'open'
          FOR UPDATE
        `,
        [user.id],
      )
      const register = registerResult.rows[0]
      if (!register) throw new PosError(409, 'No tienes una caja abierta para realizar el corte.')

      const [salesResult, paymentsResult, withdrawalsResult] = await Promise.all([
        client.query(
          `
            SELECT COUNT(*)::int AS sales_count,
              COALESCE(SUM(total_mxn), 0)::text AS sales_total_mxn
            FROM public.pos_sales
            WHERE register_id = $1
          `,
          [register.id],
        ),
        client.query(
          `
            SELECT method, COALESCE(SUM(amount), 0)::text AS amount,
              COALESCE(SUM(amount_mxn), 0)::text AS amount_mxn
            FROM public.pos_sale_payments AS payments
            JOIN public.pos_sales AS sales ON sales.id = payments.sale_id
            WHERE sales.register_id = $1
            GROUP BY method
          `,
          [register.id],
        ),
        client.query(
          `
            SELECT currency, COALESCE(SUM(-amount), 0)::text AS amount
            FROM public.cash_register_movements
            WHERE register_id = $1
              AND movement_type IN ('withdrawal_mxn', 'withdrawal_usd')
            GROUP BY currency
          `,
          [register.id],
        ),
      ])
      const expectedMxn = readCents(register.balance_mxn, 'El saldo MXN', { allowZero: true })
      const expectedUsd = readCents(register.balance_usd, 'El saldo USD', { allowZero: true })
      const differenceMxn = countedMxn - expectedMxn
      const differenceUsd = countedUsd - expectedUsd
      const updateResult = await client.query(
        `
          UPDATE public.cash_register_sessions
          SET status = 'closed', closed_at = CURRENT_TIMESTAMP,
            closing_expected_mxn = $2, closing_expected_usd = $3,
            closing_counted_mxn = $4, closing_counted_usd = $5,
            closing_difference_mxn = $6, closing_difference_usd = $7
          WHERE id = $1
          RETURNING closed_at
        `,
        [
          register.id,
          fromCents(expectedMxn),
          fromCents(expectedUsd),
          fromCents(countedMxn),
          fromCents(countedUsd),
          fromCents(differenceMxn),
          fromCents(differenceUsd),
        ],
      )
      await client.query('COMMIT')
      closingTicket = {
        registerId: register.id,
        cashier: user.fullName || user.username,
        openedAt: register.opened_at,
        closedAt: updateResult.rows[0].closed_at,
        openingMxn: asNumber(register.opening_mxn),
        openingUsd: asNumber(register.opening_usd),
        salesCount: salesResult.rows[0].sales_count,
        salesTotalMxn: asNumber(salesResult.rows[0].sales_total_mxn),
        payments: Object.fromEntries(paymentsResult.rows.map((row) => [
          row.method,
          { amount: asNumber(row.amount), amountMxn: asNumber(row.amount_mxn) },
        ])),
        withdrawals: Object.fromEntries(withdrawalsResult.rows.map((row) => [
          row.currency,
          asNumber(row.amount),
        ])),
        expectedMxn: fromCents(expectedMxn),
        expectedUsd: fromCents(expectedUsd),
        countedMxn: fromCents(countedMxn),
        countedUsd: fromCents(countedUsd),
        differenceMxn: fromCents(differenceMxn),
        differenceUsd: fromCents(differenceUsd),
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    return closingTicket
  }
}
