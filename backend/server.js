import express from 'express'
import { OAuth2Client } from 'google-auth-library'
import { Auth, AuthError } from './auth.js'
import { pool } from './database.js'
import { syncMagicCatalog } from './magic-catalog.js'
import { PaymentError, Payments } from './payments.js'
import { convertUsdPriceToMxnCents, fromCents } from './pricing.js'

const app = express()
const port = Number(process.env.PORT || 3001)
const frontendOrigin = process.env.FRONTEND_URL?.trim()
  ? new URL(process.env.FRONTEND_URL.trim()).origin
  : ''
const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || ''
const googleAuthClient = googleClientId ? new OAuth2Client(googleClientId) : null
const auth = new Auth({ pool, googleAuthClient, googleClientId })
const payments = new Payments({ pool })
const requireAuth = auth.requireAuth()
const defaultPageSize = 12
const maxPageSize = 48
const maxPageNumber = 10000

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port.')
}

app.disable('x-powered-by')
app.use((request, response, next) => {
  const origin = request.get('origin')
  if (frontendOrigin && origin === frontendOrigin) {
    response.setHeader('Access-Control-Allow-Origin', frontendOrigin)
    response.setHeader('Access-Control-Allow-Credentials', 'true')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    response.setHeader('Vary', 'Origin')

    if (request.method === 'OPTIONS') {
      response.sendStatus(204)
      return
    }
  }
  next()
})
app.use(express.json({ limit: '10kb' }))

function parsePageParameter(value, defaultValue, maximum) {
  if (value === undefined) {
    return defaultValue
  }

  if (typeof value !== 'string') {
    return null
  }

  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, maximum)
    : null
}

function respondAuthError(response, error, context, fallbackMessage) {
  if (error instanceof AuthError) {
    response.status(error.status).json({ error: error.message })
    return
  }

  console.error(`${context}:`, error.message)
  response.status(500).json({ error: fallbackMessage })
}

function respondPaymentError(response, error, context, fallbackMessage) {
  if (error instanceof PaymentError) {
    response.status(error.status).json({ error: error.message })
    return
  }

  console.error(`${context}:`, error.message)
  response.status(500).json({ error: fallbackMessage })
}

app.get('/api/health', async (_request, response) => {
  try {
    await pool.query('SELECT 1')
    response.json({ status: 'ok', database: 'connected' })
  } catch (error) {
    console.error('PostgreSQL health check failed:', error.message)
    response.status(503).json({ status: 'error', database: 'unavailable' })
  }
})

app.get('/api/auth/google/config', (_request, response) => {
  if (!googleClientId) {
    response.status(503).json({
      error: 'Google no está configurado. Añade GOOGLE_CLIENT_ID a backend/.env.',
    })
    return
  }

  response.json({ clientId: googleClientId })
})

app.get('/api/auth/me', async (request, response) => {
  try {
    const user = await auth.getSessionUser(request, response)
    response.json({ authenticated: Boolean(user), user })
  } catch (error) {
    respondAuthError(response, error, 'Session lookup failed', 'No se pudo consultar la sesión.')
  }
})

app.post('/api/auth/register', async (request, response) => {
  try {
    const user = await auth.registerWithEmail(request.body, response)
    response.status(201).json({ user })
  } catch (error) {
    respondAuthError(response, error, 'Email registration failed', 'No se pudo crear la cuenta.')
  }
})

app.post('/api/auth/login', async (request, response) => {
  try {
    const user = await auth.signInWithPassword(request.body, response)
    response.json({ user })
  } catch (error) {
    respondAuthError(response, error, 'Password sign-in failed', 'No se pudo iniciar sesión.')
  }
})

app.post('/api/auth/google', async (request, response) => {
  try {
    const result = await auth.signInWithGoogle(request.body, response)
    response.json(result)
  } catch (error) {
    respondAuthError(response, error, 'Google sign-in failed', 'No se pudo iniciar sesión con Google.')
  }
})

app.post('/api/auth/google/confirm', async (request, response) => {
  try {
    const user = await auth.confirmGoogleSignIn(request.body, response)
    response.json({ user })
  } catch (error) {
    respondAuthError(response, error, 'Google account confirmation failed', 'No se pudo confirmar la cuenta de Google.')
  }
})

app.post('/api/auth/logout', async (request, response) => {
  try {
    await auth.signOut(request, response)
    response.status(204).end()
  } catch (error) {
    respondAuthError(response, error, 'Sign-out failed', 'No se pudo cerrar la sesión.')
  }
})

app.post('/api/payments/checkout', requireAuth, async (request, response) => {
  try {
    const checkout = await payments.createCheckout(request.authUser, request.body)
    response.status(201).json(checkout)
  } catch (error) {
    respondPaymentError(response, error, 'Checkout creation failed', 'No se pudo iniciar el pago.')
  }
})

app.get('/api/payments/orders/:id', requireAuth, async (request, response) => {
  try {
    const order = await payments.getOrder(request.authUser.id, request.params.id)
    response.json({ order })
  } catch (error) {
    respondPaymentError(response, error, 'Payment order lookup failed', 'No se pudo consultar el pedido.')
  }
})

app.post('/api/payments/mercadopago/webhook', async (request, response) => {
  try {
    const result = await payments.processWebhook(request)
    response.status(200).json({ received: true, processed: result.processed })
  } catch (error) {
    respondPaymentError(response, error, 'Mercado Pago webhook failed', 'No se pudo procesar la notificación de pago.')
  }
})

app.get('/api/cards', async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search

  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({
      error: 'Use positive page and limit values and a search of at most 100 characters.',
    })
    return
  }

  const trimmedSearch = search.trim()
  const queryParameters = []
  let whereClause = ''

  if (trimmedSearch) {
    queryParameters.push(`%${trimmedSearch}%`)
    whereClause = `
      WHERE name ILIKE $1
        OR card_name ILIKE $1
        OR set_name ILIKE $1
        OR set_code ILIKE $1
        OR collector_number ILIKE $1
    `
  }

  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit

  try {
    const [countResult, cardsResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM public.magic_inventory ${whereClause}`,
        queryParameters,
      ),
      pool.query(
        `
          SELECT
            id,
            tcg,
            external_id,
            name,
            card_name,
            set_code,
            expansion,
            set_name,
            collector_number,
            series,
            rarity,
            mana_cost,
            type_line,
            colors,
            image_url,
            image_small_url,
            image_normal_url,
            image_large_url,
            market_price,
            foil_price,
            foil,
            quantity,
            released_at
          FROM public.magic_inventory
          ${whereClause}
          ORDER BY updated_at DESC NULLS LAST, id DESC
          LIMIT $${limitParameter}
          OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])

    let exchangeRate = null
    if (cardsResult.rows.length > 0) {
      try {
        exchangeRate = await payments.getExchangeRate()
      } catch (error) {
        console.error('Inventory price conversion failed:', error.message)
      }
    }

    const items = cardsResult.rows.map((card) => {
      const selectedPrice = card.foil ? card.foil_price : card.market_price
      const priceMxnCents = exchangeRate
        ? convertUsdPriceToMxnCents(selectedPrice, exchangeRate.rate)
        : null
      return {
        ...card,
        price_mxn: priceMxnCents === null ? null : fromCents(priceMxnCents),
      }
    })

    response.json({
      items,
      exchangeRateDate: exchangeRate?.date || null,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Card inventory query failed:', error.message)
    response.status(500).json({ error: 'Unable to load card inventory.' })
  }
})

const server = app.listen(port, () => {
  console.log(`Backend listening on http://localhost:${port}`)
})

async function releaseExpiredReservations() {
  try {
    const releasedCount = await payments.releaseExpiredReservations()
    if (releasedCount > 0) {
      console.log(`Released ${releasedCount} expired payment reservation(s).`)
    }
  } catch (error) {
    console.error('Expired payment reservation cleanup failed:', error.message)
  }
}

const reservationCleanupInterval = setInterval(releaseExpiredReservations, 60_000)
reservationCleanupInterval.unref()
releaseExpiredReservations()

async function refreshMagicCatalog() {
  try {
    const result = await syncMagicCatalog(pool)
    if (result.status === 'updated') {
      console.log(`Scryfall catalog synchronized: ${result.cards} card(s) across ${result.pages} page(s).`)
    }
  } catch (error) {
    console.error('Scryfall catalog synchronization failed:', error.message)
  }
}

const magicCatalogSyncInterval = setInterval(refreshMagicCatalog, 24 * 60 * 60 * 1000)
magicCatalogSyncInterval.unref()
refreshMagicCatalog()

function shutdown() {
  clearInterval(reservationCleanupInterval)
  clearInterval(magicCatalogSyncInterval)
  server.close((error) => {
    if (error) {
      console.error('Backend shutdown failed:', error.message)
      process.exitCode = 1
    }

    pool.end().catch((poolError) => {
      console.error('PostgreSQL pool shutdown failed:', poolError.message)
      process.exitCode = 1
    })
  })
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
