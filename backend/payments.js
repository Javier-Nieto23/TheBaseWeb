import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { convertUsdPriceToMxnCents, fromCents, toCents } from './pricing.js'

const mercadoPagoApiUrl = 'https://api.mercadopago.com'
const banxicoApiUrl = 'https://www.banxico.org.mx/SieAPIRest/service/v1/series/SF43718/datos/oportuno'
const reservationDurationMs = 30 * 60 * 1000
const exchangeRateCacheDurationMs = 5 * 60 * 1000
const orderIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const paymentIdPattern = /^\d{1,32}$/

function parseJsonResponse(response, provider) {
  return response.json().catch(() => {
    throw new PaymentError(502, `${provider} devolvió una respuesta inválida.`)
  })
}

function isHttpsUrl(value, label) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new PaymentError(503, `${label} debe ser una URL HTTPS válida.`)
  }

  if (url.protocol !== 'https:' || /(^|\.)localhost$|^127\./i.test(url.hostname)) {
    throw new PaymentError(503, `${label} debe usar un dominio público HTTPS.`)
  }

  return url
}

function isMercadoPagoUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
      && (url.hostname === 'mercadopago.com' || url.hostname.endsWith('.mercadopago.com')
        || url.hostname === 'mercadopago.com.mx' || url.hostname.endsWith('.mercadopago.com.mx'))
  } catch {
    return false
  }
}

function verifyWebhookSignature(request, secret) {
  const signatureHeader = request.get('x-signature') || ''
  const requestId = request.get('x-request-id') || ''
  const dataId = String(request.body?.data?.id || request.query['data.id'] || '').toLowerCase()
  const values = Object.fromEntries(
    signatureHeader.split(',').map((part) => {
      const separator = part.indexOf('=')
      return separator < 0
        ? ['', '']
        : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
    }),
  )

  if (!values.ts || !values.v1 || !requestId || !dataId) return false

  const manifest = `id:${dataId};request-id:${requestId};ts:${values.ts};`
  const expected = createHmac('sha256', secret).update(manifest).digest()
  let received
  try {
    received = Buffer.from(values.v1, 'hex')
  } catch {
    return false
  }

  return received.length === expected.length && timingSafeEqual(received, expected)
}

export class PaymentError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export class Payments {
  constructor({
    pool,
    accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim() || '',
    banxicoToken = process.env.BANXICO_API_TOKEN?.trim() || '',
    publicAppUrl = process.env.PUBLIC_APP_URL?.trim() || '',
    webhookUrl = process.env.MERCADOPAGO_WEBHOOK_URL?.trim() || '',
    webhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim() || '',
    environment = process.env.MERCADOPAGO_ENVIRONMENT?.trim() || 'sandbox',
    fetchImplementation = fetch,
    now = () => new Date(),
  }) {
    this.pool = pool
    this.accessToken = accessToken
    this.banxicoToken = banxicoToken
    this.publicAppUrl = publicAppUrl
    this.webhookUrl = webhookUrl
    this.webhookSecret = webhookSecret
    this.environment = environment
    this.fetch = fetchImplementation
    this.now = now
    this.exchangeRateCache = null
    this.exchangeRateCacheExpiresAt = 0
    this.exchangeRateRequest = null
  }

  async getExchangeRate() {
    if (this.exchangeRateCache && this.exchangeRateCacheExpiresAt > this.now().getTime()) {
      return this.exchangeRateCache
    }

    if (!this.exchangeRateRequest) {
      this.exchangeRateRequest = this.fetchExchangeRate()
        .then((exchangeRate) => {
          this.exchangeRateCache = exchangeRate
          this.exchangeRateCacheExpiresAt = this.now().getTime() + exchangeRateCacheDurationMs
          return exchangeRate
        })
        .finally(() => {
          this.exchangeRateRequest = null
        })
    }

    return this.exchangeRateRequest
  }

  async fetchExchangeRate() {
    if (!this.banxicoToken) {
      throw new PaymentError(503, 'El servicio de tipo de cambio no está configurado.')
    }

    let response
    try {
      response = await this.fetch(banxicoApiUrl, {
        headers: { 'Bmx-Token': this.banxicoToken },
        signal: AbortSignal.timeout(10000),
      })
    } catch (error) {
      console.error('Banxico exchange-rate request failed:', error.message)
      throw new PaymentError(502, 'No se pudo consultar el tipo de cambio. Intenta de nuevo.')
    }

    if (!response.ok) {
      console.error('Banxico exchange-rate request returned status:', response.status)
      throw new PaymentError(502, 'No se pudo consultar el tipo de cambio. Intenta de nuevo.')
    }

    const data = await parseJsonResponse(response, 'Banxico')
    const observation = data?.bmx?.series?.[0]?.datos?.[0]
    const rate = Number(observation?.dato)
    if (!Number.isFinite(rate) || rate <= 0 || !observation?.fecha) {
      throw new PaymentError(502, 'Banxico no devolvió un tipo de cambio válido.')
    }

    return { rate, date: observation.fecha }
  }

  async reserveOrder(user, cartItems, exchangeRate) {
    if (
      cartItems.some((item) => (item.type || 'card') === 'card' || item.type === 'pokemon') &&
      !exchangeRate
    ) {
      throw new PaymentError(503, 'El tipo de cambio no está disponible para cartas.')
    }

    const orderId = randomUUID()
    const expiresAt = new Date(this.now().getTime() + reservationDurationMs)
    const client = await this.pool.connect()
    let order

    try {
      await client.query('BEGIN')
      const cardIds = cartItems
        .filter((item) => (item.type || 'card') === 'card')
        .map((item) => item.id)
      const pokemonIds = cartItems
        .filter((item) => item.type === 'pokemon')
        .map((item) => item.id)
      const sealedIds = cartItems.filter((item) => item.type === 'sealed').map((item) => item.id)
      const accessoryIds = cartItems
        .filter((item) => item.type === 'accessory')
        .map((item) => item.id)
      const cardInventory = cardIds.length > 0
        ? await client.query(
          `
            SELECT
              id,
              name,
              card_name,
              market_price::text AS market_price,
              foil_price::text AS foil_price,
              foil,
              quantity
            FROM public.magic_inventory
            WHERE id = ANY($1::bigint[])
            ORDER BY id
            FOR UPDATE
          `,
          [cardIds],
        )
        : { rows: [] }
      const pokemonInventory = pokemonIds.length > 0
        ? await client.query(
          `
            SELECT
              id,
              name,
              name AS card_name,
              market_price::text AS market_price,
              foil_price::text AS foil_price,
              foil,
              quantity
            FROM public.pokemon_inventory
            WHERE id = ANY($1::bigint[])
            ORDER BY id
            FOR UPDATE
          `,
          [pokemonIds],
        )
        : { rows: [] }
      const sealedInventory = sealedIds.length > 0
        ? await client.query(
          `
            SELECT inventory.id, catalog.name, inventory.price_mxn::text AS price_mxn,
              inventory.quantity
            FROM public.tcg_sealed_inventory AS inventory
            JOIN public.tcg_sealed_catalog AS catalog
              ON catalog.id = inventory.catalog_id
            WHERE inventory.id = ANY($1::bigint[]) AND inventory.active = TRUE
            ORDER BY inventory.id
            FOR UPDATE OF inventory
          `,
          [sealedIds],
        )
        : { rows: [] }
      const accessoryInventory = accessoryIds.length > 0
        ? await client.query(
          `
            SELECT id, name, price_mxn::text AS price_mxn, quantity
            FROM public.accessories_inventory
            WHERE id = ANY($1::bigint[]) AND active = TRUE
            ORDER BY id
            FOR UPDATE
          `,
          [accessoryIds],
        )
        : { rows: [] }
      const inventoryByKey = new Map([
        ...cardInventory.rows.map((item) => [`card:${Number(item.id)}`, item]),
        ...pokemonInventory.rows.map((item) => [`pokemon:${Number(item.id)}`, item]),
        ...sealedInventory.rows.map((item) => [`sealed:${Number(item.id)}`, item]),
        ...accessoryInventory.rows.map((item) => [`accessory:${Number(item.id)}`, item]),
      ])

      if (inventoryByKey.size !== cartItems.length) {
        throw new PaymentError(409, 'Uno o más artículos ya no están disponibles.')
      }

      const orderItems = []
      let totalUsdCents = exchangeRate ? 0 : null
      let totalMxnCents = 0

      for (const requestedItem of cartItems) {
        const type = requestedItem.type || 'card'
        const item = inventoryByKey.get(`${type}:${requestedItem.id}`)
        const quantity = requestedItem.quantity
        const isMxnPriced = type === 'sealed' || type === 'accessory'
        const unitUsdCents = isMxnPriced
          ? exchangeRate
            ? Math.round(toCents(item.price_mxn) / exchangeRate.rate)
            : null
          : toCents(item.foil ? item.foil_price : item.market_price)
        const unitMxnCents = isMxnPriced
          ? toCents(item.price_mxn)
          : convertUsdPriceToMxnCents(
            item.foil ? item.foil_price : item.market_price,
            exchangeRate.rate,
          )
        if (
          !Number.isSafeInteger(item.quantity) ||
          item.quantity < quantity ||
          ((type === 'card' || type === 'pokemon') && unitUsdCents === null) ||
          (unitUsdCents !== null && unitUsdCents < 0) ||
          unitMxnCents === null ||
          unitMxnCents < 1
        ) {
          throw new PaymentError(409, 'El precio o las existencias de un artículo cambiaron. Actualiza el carrito.')
        }

        const lineUsdCents = unitUsdCents === null ? null : unitUsdCents * quantity
        const lineMxnCents = unitMxnCents * quantity
        if (
          (lineUsdCents !== null && !Number.isSafeInteger(lineUsdCents)) ||
          !Number.isSafeInteger(lineMxnCents) ||
          (lineUsdCents !== null && !Number.isSafeInteger(totalUsdCents + lineUsdCents)) ||
          !Number.isSafeInteger(totalMxnCents + lineMxnCents)
        ) {
          throw new PaymentError(400, 'El total del pedido excede el límite permitido.')
        }

        const title = (item.card_name?.trim() || item.name).slice(0, 255)
        orderItems.push({
          type,
          id: requestedItem.id,
          title,
          quantity,
          foil: (type === 'card' || type === 'pokemon') && item.foil === true,
          unitUsdCents,
          unitMxnCents,
        })
        if (lineUsdCents !== null) totalUsdCents += lineUsdCents
        totalMxnCents += lineMxnCents
      }

      await client.query(
        `
          INSERT INTO public.payment_orders (
            id, user_id, status, currency, usd_mxn_rate, exchange_rate_date,
            total_usd, total_mxn, expires_at
          )
          VALUES ($1, $2, 'pending', 'MXN', $3, $4, $5, $6, $7)
        `,
        [
          orderId,
          user.id,
          exchangeRate?.rate.toFixed(6) || null,
          exchangeRate?.date || null,
          totalUsdCents === null ? null : fromCents(totalUsdCents),
          fromCents(totalMxnCents),
          expiresAt,
        ],
      )

      for (const item of orderItems) {
        if (item.type === 'sealed') {
          await client.query(
            `
              UPDATE public.tcg_sealed_inventory
              SET quantity = quantity - $1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $2
            `,
            [item.quantity, item.id],
          )
        } else if (item.type === 'accessory') {
          await client.query(
            `
              UPDATE public.accessories_inventory
              SET quantity = quantity - $1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $2
            `,
            [item.quantity, item.id],
          )
        } else if (item.type === 'pokemon') {
          await client.query(
            `
              UPDATE public.pokemon_inventory
              SET quantity = quantity - $1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $2
            `,
            [item.quantity, item.id],
          )
        } else {
          await client.query(
            `
              UPDATE public.magic_inventory
              SET quantity = quantity - $1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $2
            `,
            [item.quantity, item.id],
          )
        }
        await client.query(
          `
            INSERT INTO public.payment_order_items (
                order_id, inventory_id, pokemon_inventory_id, sealed_inventory_id,
                  inventory_type, title, quantity, unit_price_usd, unit_price_mxn, foil,
                  accessory_inventory_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          `,
          [
            orderId,
            item.type === 'card' ? item.id : null,
            item.type === 'pokemon' ? item.id : null,
            item.type === 'sealed' ? item.id : null,
            item.type,
            item.title,
            item.quantity,
            item.unitUsdCents === null ? null : fromCents(item.unitUsdCents),
            fromCents(item.unitMxnCents),
            item.foil,
            item.type === 'accessory' ? item.id : null,
          ],
        )
      }

      await client.query('COMMIT')
      order = {
        id: orderId,
        items: orderItems,
        totalUsdCents,
        totalMxnCents,
        exchangeRate,
        expiresAt,
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    return order
  }

  async createCheckout(user, input) {
    if (!this.accessToken) {
      throw new PaymentError(503, 'Mercado Pago no está configurado. Añade MERCADOPAGO_ACCESS_TOKEN al backend.')
    }

    const returnUrl = this.publicAppUrl
      ? isHttpsUrl(this.publicAppUrl, 'PUBLIC_APP_URL')
      : null
    const notificationUrl = this.webhookUrl
      ? isHttpsUrl(this.webhookUrl, 'MERCADOPAGO_WEBHOOK_URL')
      : null

    if (!Array.isArray(input?.items) || input.items.length === 0 || input.items.length > 100) {
      throw new PaymentError(400, 'El carrito debe contener entre 1 y 100 artículos.')
    }

    const itemsById = new Map()
    for (const item of input.items) {
      const id = typeof item?.id === 'number'
        ? item.id
        : typeof item?.id === 'string' && /^\d+$/.test(item.id)
          ? Number(item.id)
          : NaN
      const type = item?.type === undefined ? 'card' : item.type
      if (
        !Number.isSafeInteger(id) ||
        id < 1 ||
        (type !== 'card' && type !== 'pokemon' && type !== 'sealed' && type !== 'accessory') ||
        !Number.isSafeInteger(item?.quantity) ||
        item.quantity < 1
      ) {
        throw new PaymentError(400, 'El carrito contiene artículos o cantidades inválidas.')
      }
      const key = `${type}:${id}`
      const quantity = (itemsById.get(key)?.quantity || 0) + item.quantity
      if (!Number.isSafeInteger(quantity)) {
        throw new PaymentError(400, 'La cantidad de un artículo excede el límite permitido.')
      }
      itemsById.set(key, { id, type, quantity })
    }

    const cartItems = [...itemsById.values()]
    const hasCardItems = cartItems.some((item) => item.type === 'card' || item.type === 'pokemon')
    const exchangeRate = hasCardItems ? await this.getExchangeRate() : null
    const order = await this.reserveOrder(user, cartItems, exchangeRate)
    const now = this.now()
    const preference = {
      items: order.items.map((item) => ({
        id: `${item.type}-${item.id}`,
        title: item.title,
        quantity: item.quantity,
        unit_price: Number(fromCents(item.unitMxnCents)),
        currency_id: 'MXN',
      })),
      external_reference: order.id,
      expires: true,
      expiration_date_from: now.toISOString(),
      expiration_date_to: order.expiresAt.toISOString(),
      metadata: {
        order_id: order.id,
      },
    }
    if (exchangeRate) {
      preference.metadata.exchange_rate = exchangeRate.rate
      preference.metadata.exchange_rate_date = exchangeRate.date
    }

    if (user.email) {
      preference.payer = { email: user.email }
    }
    if (returnUrl) {
      const checkoutReturnUrl = new URL(returnUrl)
      checkoutReturnUrl.searchParams.set('payment_order', order.id)
      preference.back_urls = {
        success: checkoutReturnUrl.toString(),
        pending: checkoutReturnUrl.toString(),
        failure: checkoutReturnUrl.toString(),
      }
      preference.auto_return = 'approved'
    }
    if (notificationUrl) {
      preference.notification_url = notificationUrl.toString()
    }

    try {
      const response = await this.fetch(`${mercadoPagoApiUrl}/checkout/preferences`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(preference),
        signal: AbortSignal.timeout(15000),
      })
      const data = await parseJsonResponse(response, 'Mercado Pago')
      if (!response.ok) {
        console.error('Mercado Pago preference request returned status:', response.status)
        throw new PaymentError(502, 'Mercado Pago no pudo iniciar el pago. Intenta de nuevo.')
      }

      const checkoutUrl = this.environment === 'production'
        ? data.init_point
        : data.sandbox_init_point || data.init_point
      if (!data.id || typeof checkoutUrl !== 'string' || !isMercadoPagoUrl(checkoutUrl)) {
        throw new PaymentError(502, 'Mercado Pago no devolvió una liga de pago válida.')
      }

      await this.pool.query(
        `
          UPDATE public.payment_orders
          SET preference_id = $1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND status = 'pending'
        `,
        [String(data.id), order.id],
      )

      return {
        orderId: order.id,
        checkoutUrl,
        totalUsd: order.totalUsdCents === null ? null : fromCents(order.totalUsdCents),
        totalMxn: fromCents(order.totalMxnCents),
        exchangeRate: exchangeRate?.rate || null,
        exchangeRateDate: exchangeRate?.date || null,
        expiresAt: order.expiresAt,
      }
    } catch (error) {
      try {
        await this.releaseOrder(order.id, 'preference_failed')
      } catch (releaseError) {
        console.error('Failed to release inventory after preference failure:', releaseError.message)
      }

      if (error instanceof PaymentError) throw error
      console.error('Mercado Pago preference request failed:', error.message)
      throw new PaymentError(502, 'No se pudo iniciar el pago. Intenta de nuevo.')
    }
  }

  async restoreOrderItems(client, orderId) {
    const result = await client.query(
      `
        SELECT inventory_id, pokemon_inventory_id, sealed_inventory_id,
          accessory_inventory_id, inventory_type, quantity
        FROM public.payment_order_items
        WHERE order_id = $1
      `,
      [orderId],
    )

    for (const item of result.rows) {
      if (item.inventory_type === 'sealed') {
        await client.query(
          `
            UPDATE public.tcg_sealed_inventory
            SET quantity = quantity + $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
          `,
          [item.quantity, item.sealed_inventory_id],
        )
      } else if (item.inventory_type === 'accessory') {
        await client.query(
          `
            UPDATE public.accessories_inventory
            SET quantity = quantity + $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
          `,
          [item.quantity, item.accessory_inventory_id],
        )
      } else if (item.inventory_type === 'pokemon') {
        await client.query(
          `
            UPDATE public.pokemon_inventory
            SET quantity = quantity + $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
          `,
          [item.quantity, item.pokemon_inventory_id],
        )
      } else {
        await client.query(
          `
            UPDATE public.magic_inventory
            SET quantity = quantity + $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
          `,
          [item.quantity, item.inventory_id],
        )
      }
    }
  }

  async releaseOrder(orderId, status) {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        'SELECT status FROM public.payment_orders WHERE id = $1 FOR UPDATE',
        [orderId],
      )
      if (result.rows[0]?.status === 'pending') {
        await this.restoreOrderItems(client, orderId)
        await client.query(
          `
            UPDATE public.payment_orders
            SET status = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
          `,
          [orderId, status],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async releaseExpiredReservations() {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const expired = await client.query(
        `
          SELECT id
          FROM public.payment_orders
          WHERE status = 'pending' AND expires_at <= CURRENT_TIMESTAMP
          ORDER BY expires_at
          FOR UPDATE SKIP LOCKED
          LIMIT 50
        `,
      )
      for (const order of expired.rows) {
        await this.restoreOrderItems(client, order.id)
        await client.query(
          `
            UPDATE public.payment_orders
            SET status = 'expired', updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
          `,
          [order.id],
        )
      }
      await client.query('COMMIT')
      return expired.rowCount
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async getOrder(userId, orderId) {
    if (typeof orderId !== 'string' || !orderIdPattern.test(orderId)) {
      throw new PaymentError(400, 'El número de pedido no es válido.')
    }

    const result = await this.pool.query(
      `
        SELECT id, status, currency, total_usd, total_mxn,
          usd_mxn_rate, exchange_rate_date, expires_at, paid_at
        FROM public.payment_orders
        WHERE id = $1 AND user_id = $2
      `,
      [orderId, userId],
    )
    if (!result.rows[0]) {
      throw new PaymentError(404, 'No se encontró el pedido.')
    }
    return result.rows[0]
  }

  async requestMercadoPagoPayment(paymentId) {
    if (!this.accessToken) {
      throw new PaymentError(503, 'Mercado Pago no está configurado.')
    }
    const response = await this.fetch(`${mercadoPagoApiUrl}/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: AbortSignal.timeout(10000),
    })
    const payment = await parseJsonResponse(response, 'Mercado Pago')
    if (!response.ok) {
      console.error('Mercado Pago payment lookup returned status:', response.status)
      throw new PaymentError(502, 'No se pudo verificar el pago con Mercado Pago.')
    }
    return payment
  }

  async refundMercadoPagoPayment(paymentId) {
    const response = await this.fetch(`${mercadoPagoApiUrl}/v1/payments/${paymentId}/refunds`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) {
      console.error('Mercado Pago refund request returned status:', response.status)
      return false
    }
    return true
  }

  async processWebhook(request) {
    const topic = String(request.query.type || request.query.topic || request.body?.type || '')
    const paymentId = String(request.body?.data?.id || request.query['data.id'] || '')
    if (topic !== 'payment' && !paymentId) return { processed: false }
    if (!paymentIdPattern.test(paymentId)) return { processed: false }
    if (this.webhookSecret && !verifyWebhookSignature(request, this.webhookSecret)) {
      throw new PaymentError(401, 'La firma de la notificación no es válida.')
    }

    const payment = await this.requestMercadoPagoPayment(paymentId)
    if (
      typeof payment.external_reference !== 'string' ||
      !orderIdPattern.test(payment.external_reference)
    ) {
      return { processed: false }
    }

    const client = await this.pool.connect()
    let refundPaymentId = null
    let refundOrderId = null
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `
          SELECT id, status, payment_id, total_mxn, currency, expires_at
          FROM public.payment_orders
          WHERE id = $1
          FOR UPDATE
        `,
        [payment.external_reference],
      )
      const order = result.rows[0]
      if (!order) {
        await client.query('COMMIT')
        return { processed: false }
      }

      if (payment.status === 'approved') {
        const actualCents = toCents(payment.transaction_amount)
        const expectedCents = toCents(order.total_mxn)
        const validPayment = payment.currency_id === order.currency
          && actualCents !== null
          && actualCents === expectedCents

        if (
          order.status === 'pending' &&
          new Date(order.expires_at).getTime() > this.now().getTime() &&
          validPayment
        ) {
          await client.query(
            `
              UPDATE public.payment_orders
              SET status = 'paid', payment_id = $2, paid_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `,
            [order.id, paymentId],
          )
        } else if (order.payment_id !== paymentId) {
          refundPaymentId = paymentId
          if (order.status === 'pending') {
            const releaseStockAfterRefund = validPayment === false
              || new Date(order.expires_at).getTime() <= this.now().getTime()
            await client.query(
              `
                UPDATE public.payment_orders
                SET status = 'refund_required', payment_id = $2,
                  release_stock_after_refund = $3, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
              [order.id, paymentId, releaseStockAfterRefund],
            )
            refundOrderId = order.id
          } else if (order.status === 'expired') {
            await client.query(
              `
                UPDATE public.payment_orders
                SET status = 'refund_required', payment_id = $2,
                  release_stock_after_refund = FALSE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
              [order.id, paymentId],
            )
            refundOrderId = order.id
          } else if (order.status === 'refund_required' && order.payment_id === paymentId) {
            refundOrderId = order.id
            refundPaymentId = paymentId
          } else if (order.status === 'refund_required') {
            refundPaymentId = paymentId
          } else if (order.status !== 'paid' && !order.payment_id) {
            await client.query(
              `
                UPDATE public.payment_orders
                SET status = 'refund_required', payment_id = $2,
                  release_stock_after_refund = FALSE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
              [order.id, paymentId],
            )
            refundOrderId = order.id
          }
        }
      }

      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    if (refundPaymentId) {
      let refunded = false
      try {
        refunded = await this.refundMercadoPagoPayment(refundPaymentId)
      } catch (error) {
        console.error('Mercado Pago refund request failed:', error.message)
      }

      if (refunded && refundOrderId) {
        const client = await this.pool.connect()
        try {
          await client.query('BEGIN')
          const result = await client.query(
            `
              SELECT status, release_stock_after_refund
              FROM public.payment_orders
              WHERE id = $1
              FOR UPDATE
            `,
            [refundOrderId],
          )
          if (result.rows[0]?.status === 'refund_required') {
            if (result.rows[0].release_stock_after_refund) {
              await this.restoreOrderItems(client, refundOrderId)
            }
            await client.query(
              `
                UPDATE public.payment_orders
                SET status = 'refunded', release_stock_after_refund = FALSE,
                  updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
              [refundOrderId],
            )
          }
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        } finally {
          client.release()
        }
      }
    }

    return { processed: true }
  }
}
