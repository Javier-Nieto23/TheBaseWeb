import express from 'express'
import { OAuth2Client } from 'google-auth-library'
import { Auth, AuthError } from './auth.js'
import { JustTcgPokemonCatalog } from './justtcg-pokemon-catalog.js'
import { pool } from './database.js'
import { syncMagicCatalog } from './magic-catalog.js'
import { PaymentError, Payments } from './payments.js'
import { convertUsdPriceToMxnCents, fromCents } from './pricing.js'
import { PointOfSale, PosError } from './pos.js'
import { TcgCsvClient, TcgCsvError, syncTcgCsvCatalog } from './tcgcsv-catalog.js'
import { getSearchTermGroups } from '../shared/product-search.js'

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
const requireAdmin = auth.requireAdmin()
const requireCashier = auth.requireCashier()
const tcgCsv = new TcgCsvClient()
const pokemonCatalog = new JustTcgPokemonCatalog({ pool })
const pointOfSale = new PointOfSale({ pool, payments })
const defaultPageSize = 12
const maxPageSize = 48
const maxPageNumber = 10000
let tcgCatalogSyncPromise = null
let tcgCatalogSyncState = {
  running: false,
  status: 'idle',
  groupsProcessed: 0,
  groupsTotal: 0,
  productsProcessed: 0,
}
let pokemonCatalogSyncPromise = null
let pokemonCatalogSyncState = {
  running: false,
  status: 'idle',
  cardsProcessed: 0,
  pagesProcessed: 0,
  nextOffset: 0,
  totalCount: 0,
  error: null,
}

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

function buildSearchConditions(search, columns, queryParameters, normalizeAccents = false) {
  const searchColumns = normalizeAccents
    ? columns.map((column) => `translate(lower(${column}), 'áéíóúüñ', 'aeiouun')`)
    : columns
  return getSearchTermGroups(search)
    .map((termGroup) => {
      const placeholders = termGroup.map((term) => {
        queryParameters.push(`%${term}%`)
        const placeholder = `$${queryParameters.length}`
        return normalizeAccents
          ? `translate(lower(${placeholder}), 'áéíóúüñ', 'aeiouun')`
          : placeholder
      })
      const conditions = searchColumns.flatMap((column) => (
        placeholders.map((placeholder) => `${column} ILIKE ${placeholder}`)
      ))
      return `(${conditions.join(' OR ')})`
    })
    .join(' AND ')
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

class TcgRequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function respondTcgError(response, error, context, fallbackMessage) {
  if (error instanceof TcgCsvError || error instanceof TcgRequestError) {
    response.status(error.status).json({ error: error.message })
    return
  }

  console.error(`${context}:`, error.message)
  response.status(500).json({ error: fallbackMessage })
}

function respondPosError(response, error, context, fallbackMessage) {
  if (error instanceof PosError || error instanceof PaymentError || error instanceof TcgRequestError) {
    response.status(error.status).json({ error: error.message })
    return
  }

  console.error(`${context}:`, error.message)
  response.status(500).json({ error: fallbackMessage })
}

function parseCatalogInput(body) {
  const tcg = typeof body?.tcg === 'string' ? body.tcg.trim() : ''
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  const setName = typeof body?.setName === 'string' ? body.setName.trim() : ''
  const productType = typeof body?.productType === 'string' ? body.productType.trim() : ''
  const description = typeof body?.description === 'string' ? body.description.trim() : ''
  const imageUrl = typeof body?.imageUrl === 'string' ? body.imageUrl.trim() : ''

  if (!tcg || tcg.length > 120 || !name || name.length > 255) {
    throw new TcgRequestError(400, 'Selecciona un TCG e ingresa un nombre de hasta 255 caracteres.')
  }
  if (setName.length > 255 || !productType || productType.length > 80 || description.length > 5000) {
    throw new TcgRequestError(400, 'Revisa la edición, tipo de producto y descripción.')
  }
  if (imageUrl) {
    let parsedImageUrl
    try {
      parsedImageUrl = new URL(imageUrl)
    } catch {
      throw new TcgRequestError(400, 'La imagen debe ser una URL HTTPS válida.')
    }
    if (
      parsedImageUrl.protocol !== 'https:' ||
      parsedImageUrl.username ||
      parsedImageUrl.password ||
      imageUrl.length > 2048
    ) {
      throw new TcgRequestError(400, 'La imagen debe ser una URL HTTPS pública de hasta 2048 caracteres.')
    }
  }

  return {
    tcg,
    name,
    setName: setName || null,
    productType,
    description: description || null,
    imageUrl: imageUrl || null,
  }
}

function parseAccessoryInput(body) {
  const sku = typeof body?.sku === 'string' ? body.sku.trim().toUpperCase() : ''
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  const description = typeof body?.description === 'string' ? body.description.trim() : ''
  const imageUrl = typeof body?.imageUrl === 'string' ? body.imageUrl.trim() : ''
  const barcode = parseBarcode(body?.barcode)
  const priceMxn = Number(body?.priceMxn)
  const quantity = body?.quantity
  const active = body?.active === undefined ? true : body.active

  if (!sku || sku.length > 80 || !/^[A-Z0-9][A-Z0-9._/-]*$/.test(sku)) {
    throw new TcgRequestError(400, 'Ingresa un SKU único de hasta 80 caracteres.')
  }
  if (!name || name.length > 255 || description.length > 5000) {
    throw new TcgRequestError(400, 'El nombre es obligatorio y la descripción no puede superar 5,000 caracteres.')
  }
  if (
    !Number.isFinite(priceMxn)
    || priceMxn <= 0
    || priceMxn > 100000000
    || Math.round(priceMxn * 100) < 1
    || !Number.isSafeInteger(quantity)
    || quantity < 0
    || quantity > 1000000
    || typeof active !== 'boolean'
  ) {
    throw new TcgRequestError(400, 'El precio debe ser positivo y la existencia un entero entre 0 y 1,000,000.')
  }
  if (imageUrl) {
    let parsedImageUrl
    try {
      parsedImageUrl = new URL(imageUrl)
    } catch {
      throw new TcgRequestError(400, 'La imagen debe ser una URL HTTPS válida.')
    }
    if (
      parsedImageUrl.protocol !== 'https:'
      || parsedImageUrl.username
      || parsedImageUrl.password
      || imageUrl.length > 2048
    ) {
      throw new TcgRequestError(400, 'La imagen debe ser una URL HTTPS pública de hasta 2048 caracteres.')
    }
  }

  return {
    sku,
    name,
    description,
    imageUrl: imageUrl || null,
    barcode,
    priceMxn: priceMxn.toFixed(2),
    quantity,
    active,
  }
}

function parseBarcode(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') {
    throw new TcgRequestError(400, 'El código de barras debe tener hasta 100 caracteres alfanuméricos.')
  }
  const barcode = value.trim()
  if (!barcode) return null
  if (barcode.length > 100 || !/^[A-Za-z0-9._/-]+$/.test(barcode)) {
    throw new TcgRequestError(400, 'El código de barras debe tener hasta 100 caracteres alfanuméricos.')
  }
  return barcode
}

function parseInventoryInput(body) {
  const catalogId = typeof body?.catalogId === 'number'
    ? body.catalogId
    : typeof body?.catalogId === 'string' && /^\d+$/.test(body.catalogId)
      ? Number(body.catalogId)
      : NaN
  const priceMxn = Number(body?.priceMxn)
  const quantity = body?.quantity
  const barcode = parseBarcode(body?.barcode)

  if (
    !Number.isSafeInteger(catalogId) ||
    catalogId < 1 ||
    !Number.isFinite(priceMxn) ||
    priceMxn <= 0 ||
    priceMxn > 100000000 ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0 ||
    quantity > 1000000
  ) {
    throw new TcgRequestError(400, 'El precio debe ser mayor a $0 MXN y la cantidad un entero entre 0 y 1,000,000.')
  }

  return { catalogId, priceMxn: priceMxn.toFixed(2), quantity, barcode }
}

function startTcgCatalogSync(force = false) {
  if (tcgCatalogSyncPromise) return false

  tcgCatalogSyncState = {
    running: true,
    status: 'running',
    groupsProcessed: 0,
    groupsTotal: 0,
    productsProcessed: 0,
    error: null,
  }
  const syncPromise = syncTcgCsvCatalog(pool, {
    tcgCsv,
    force,
    onProgress(progress) {
      tcgCatalogSyncState = {
        ...tcgCatalogSyncState,
        ...progress,
      }
    },
  })
    .then((result) => {
      tcgCatalogSyncState = {
        ...tcgCatalogSyncState,
        running: false,
        status: result.status,
        groupsProcessed: result.groups,
        productsProcessed: result.products,
      }
    })
    .catch((error) => {
      console.error('TCGCSV sealed catalog synchronization failed:', error.message)
      tcgCatalogSyncState = {
        ...tcgCatalogSyncState,
        running: false,
        status: 'error',
        error: error.message,
      }
    })
    .finally(() => {
      tcgCatalogSyncPromise = null
    })
  tcgCatalogSyncPromise = syncPromise
  return true
}

function startPokemonCatalogSync({ dueOnly = false } = {}) {
  if (pokemonCatalogSyncPromise) return false

  pokemonCatalogSyncState = {
    running: true,
    status: 'running',
    cardsProcessed: 0,
    pagesProcessed: 0,
    nextOffset: 0,
    error: null,
  }
  const syncPromise = (dueOnly ? pokemonCatalog.syncIfDue() : pokemonCatalog.sync())
    .then((result) => {
      pokemonCatalogSyncState = {
        ...pokemonCatalogSyncState,
        running: false,
        status: result.status,
        cardsProcessed: result.cards,
        pagesProcessed: result.pages,
        nextOffset: result.nextOffset || 0,
        totalCount: result.totalCount || 0,
        syncMode: result.mode || pokemonCatalogSyncState.syncMode,
      }
    })
    .catch((error) => {
      console.error('JustTCG Pokémon catalog synchronization failed:', error.message)
      pokemonCatalogSyncState = {
        ...pokemonCatalogSyncState,
        running: false,
        status: 'error',
        error: error.message,
      }
    })
    .finally(() => {
      pokemonCatalogSyncPromise = null
    })
  pokemonCatalogSyncPromise = syncPromise
  return true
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

app.get('/api/pos/register', requireCashier, async (request, response) => {
  try {
    response.json(await pointOfSale.getRegister(request.authUser.id))
  } catch (error) {
    respondPosError(response, error, 'POS register lookup failed', 'No se pudo consultar la caja.')
  }
})

app.post('/api/pos/register/open', requireCashier, async (request, response) => {
  try {
    response.status(201).json(
      await pointOfSale.openRegister(request.authUser.id, request.body?.openingMxn),
    )
  } catch (error) {
    respondPosError(response, error, 'POS register opening failed', 'No se pudo abrir la caja.')
  }
})

app.post('/api/pos/register/withdraw', requireCashier, async (request, response) => {
  try {
    response.json(await pointOfSale.withdraw(request.authUser.id, request.body?.currency))
  } catch (error) {
    respondPosError(response, error, 'POS cash withdrawal failed', 'No se pudo registrar el retiro.')
  }
})

app.post('/api/pos/register/close', requireCashier, async (request, response) => {
  try {
    response.json(await pointOfSale.closeRegister(request.authUser, request.body))
  } catch (error) {
    respondPosError(response, error, 'POS register closing failed', 'No se pudo realizar el corte de caja.')
  }
})

app.get('/api/pos/exchange-rate', requireCashier, async (_request, response) => {
  try {
    response.json(await pointOfSale.getExchangeRate())
  } catch (error) {
    respondPosError(response, error, 'POS exchange-rate lookup failed', 'No se pudo consultar el tipo de cambio.')
  }
})

app.get('/api/pos/catalog', requireCashier, async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, 24, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search
  const category = request.query.category === undefined ? 'all' : request.query.category
  try {
    response.json(await pointOfSale.listCatalog({ page, limit, search, category }))
  } catch (error) {
    respondPosError(response, error, 'POS catalog lookup failed', 'No se pudo cargar el catálogo de ventas.')
  }
})

app.get('/api/pos/sales', requireCashier, async (request, response) => {
  try {
    response.json({ sales: await pointOfSale.listSales(request.authUser) })
  } catch (error) {
    respondPosError(response, error, 'POS sales lookup failed', 'No se pudieron cargar las ventas.')
  }
})

app.get('/api/pos/reports', requireCashier, async (request, response) => {
  try {
    response.json(await pointOfSale.getReports(request.authUser))
  } catch (error) {
    respondPosError(response, error, 'POS report lookup failed', 'No se pudieron cargar los reportes.')
  }
})

app.post('/api/pos/sales', requireCashier, async (request, response) => {
  try {
    response.status(201).json(await pointOfSale.createSale(request.authUser, request.body))
  } catch (error) {
    respondPosError(response, error, 'POS sale failed', 'No se pudo completar la venta.')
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

app.get('/api/accessories', async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search
  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({ error: 'La página, el límite o la búsqueda no son válidos.' })
    return
  }

  const queryParameters = []
  const searchConditions = buildSearchConditions(
    search,
    ['inventory.name', 'inventory.description', 'inventory.sku'],
    queryParameters,
  )
  const whereClause = `WHERE inventory.active = TRUE${searchConditions ? ` AND ${searchConditions}` : ''}`
  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit
  try {
    const [countResult, productsResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM public.accessories_inventory AS inventory ${whereClause}`,
        queryParameters,
      ),
      pool.query(
        `
          SELECT id, 'accessory'::text AS inventory_type, name, description,
            image_url, sku, 'Accesorio'::text AS product_type, price_mxn, quantity
          FROM public.accessories_inventory AS inventory
          ${whereClause}
          ORDER BY inventory.name, inventory.id
          LIMIT $${limitParameter} OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])
    response.json({
      items: productsResult.rows,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Accessory storefront lookup failed:', error.message)
    response.status(500).json({ error: 'No se pudieron cargar los accesorios.' })
  }
})

app.get(['/api/cards', '/api/pokemon-cards'], async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search
  const tcg = request.path === '/api/pokemon-cards'
    ? 'pokemon'
    : request.query.tcg === undefined
      ? 'magic'
      : request.query.tcg

  if (
    page === null ||
    limit === null ||
    typeof search !== 'string' ||
    search.length > 100 ||
    (tcg !== 'magic' && tcg !== 'pokemon')
  ) {
    response.status(400).json({
      error: 'Use a valid TCG, positive page and limit values, and a search of at most 100 characters.',
    })
    return
  }

  const tableName = tcg === 'pokemon' ? 'pokemon_inventory' : 'magic_inventory'
  const inventoryType = tcg === 'pokemon' ? 'pokemon' : 'card'
  const queryParameters = []
  const searchConditions = buildSearchConditions(
    search,
    tcg === 'pokemon'
      ? [
        'catalog.name',
        'catalog.set_name',
        'catalog.set_id',
        'catalog.number',
      ]
      : ['name', 'card_name', 'set_name', 'set_code', 'collector_number'],
    queryParameters,
  )
  const whereClause = searchConditions ? `WHERE ${searchConditions}` : ''
  const inventorySource = tcg === 'pokemon'
    ? `
      FROM public.pokemon_cards AS catalog
      INNER JOIN public.pokemon_inventory AS inventory
        ON inventory.game = catalog.game
        AND inventory.uuid = catalog.uuid
    `
    : `FROM public.${tableName}`

  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit

  try {
    const [countResult, cardsResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total ${inventorySource} ${whereClause}`,
        queryParameters,
      ),
      pool.query(
        tcg === 'pokemon'
          ? `
            SELECT
              'pokemon'::text AS inventory_type,
              inventory.id,
              catalog.game,
              catalog.uuid,
              catalog.card_id,
              catalog.name,
              catalog.set_id,
              catalog.set_name,
              catalog.number,
              catalog.tcgplayer_id,
              catalog.image_url,
              catalog.mtgjson_id,
              catalog.scryfall_id,
              catalog.rarity,
              catalog.details,
              catalog.variants,
              inventory.market_price,
              inventory.foil_price,
              inventory.foil,
              inventory.quantity
            ${inventorySource}
            ${whereClause}
            ORDER BY inventory.updated_at DESC NULLS LAST, inventory.id DESC
            LIMIT $${limitParameter}
            OFFSET $${offsetParameter}
          `
          : `
            SELECT
              '${inventoryType}'::text AS inventory_type,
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
            ${inventorySource}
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

app.get('/api/admin/pokemon/catalog/sync-status', requireAdmin, async (_request, response) => {
  try {
    const result = await pool.query(
      `
        SELECT
          last_synced_at,
          last_attempt_at,
          card_count,
          page_count,
          sync_mode,
          next_offset,
          sync_total
        FROM public.pokemon_catalog_sync
        WHERE name = 'justtcg-pokemon-v2'
      `,
    )
    const lastSync = result.rows[0]
    response.json({
      sync: {
        ...pokemonCatalogSyncState,
        configured: pokemonCatalog.isConfigured,
        lastSyncedAt: lastSync?.last_synced_at || null,
        lastAttemptAt: lastSync?.last_attempt_at || null,
        lastCardCount: lastSync?.card_count || 0,
        lastPageCount: lastSync?.page_count || 0,
        syncMode: lastSync?.sync_mode || 'initial',
        nextOffset: lastSync?.next_offset || 0,
        totalCount: lastSync?.sync_total || lastSync?.card_count || 0,
      },
    })
  } catch (error) {
    console.error('Pokémon catalog sync status query failed:', error.message)
    response.status(500).json({ error: 'No se pudo consultar el estado del catálogo Pokémon.' })
  }
})

app.post('/api/admin/pokemon/catalog/sync', requireAdmin, (_request, response) => {
  if (!pokemonCatalog.isConfigured) {
    response.status(503).json({
      error: 'Configura JUSTTCG_API_KEY en el backend antes de sincronizar.',
    })
    return
  }
  if (!startPokemonCatalogSync()) {
    response.status(409).json({ error: 'Ya hay una sincronización Pokémon en curso.' })
    return
  }
  response.status(202).json({ sync: pokemonCatalogSyncState })
})

app.get('/api/admin/pokemon/catalog', requireAdmin, async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search

  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({ error: 'Usa una página y límite válidos y una búsqueda de hasta 100 caracteres.' })
    return
  }

  const searchPattern = search.trim() ? `%${search.trim()}%` : null
  const offset = (page - 1) * limit
  try {
    const [countResult, cardsResult] = await Promise.all([
      pool.query(
        `
          SELECT COUNT(*)::int AS total
          FROM public.pokemon_cards AS card
          WHERE $1::text IS NULL
            OR card.name ILIKE $1
            OR card.set_name ILIKE $1
            OR card.set_id ILIKE $1
            OR card.number ILIKE $1
        `,
        [searchPattern],
      ),
      pool.query(
        `
          SELECT
            card.uuid,
            card.card_id,
            card.game,
            card.name,
            card.set_id,
            card.set_name,
            card.number,
            card.tcgplayer_id,
            card.image_url,
            card.mtgjson_id,
            card.scryfall_id,
            card.rarity,
            card.details,
            card.variants,
            card.market_price,
            card.foil_price,
            normal_inventory.id AS normal_inventory_id,
            normal_inventory.quantity AS normal_quantity,
            normal_inventory.barcode AS normal_barcode,
            foil_inventory.id AS foil_inventory_id,
            foil_inventory.quantity AS foil_quantity,
            foil_inventory.barcode AS foil_barcode
          FROM public.pokemon_cards AS card
          LEFT JOIN public.pokemon_inventory AS normal_inventory
            ON normal_inventory.game = card.game
              AND normal_inventory.uuid = card.uuid
              AND normal_inventory.foil = FALSE
          LEFT JOIN public.pokemon_inventory AS foil_inventory
            ON foil_inventory.game = card.game
              AND foil_inventory.uuid = card.uuid
              AND foil_inventory.foil = TRUE
          WHERE $1::text IS NULL OR card.name ILIKE $1 OR card.set_name ILIKE $1
            OR card.set_id ILIKE $1 OR card.number ILIKE $1
          ORDER BY card.name, card.set_name, card.number
          LIMIT $2 OFFSET $3
        `,
        [searchPattern, limit, offset],
      ),
    ])
    response.json({
      items: cardsResult.rows,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Pokémon catalog query failed:', error.message)
    response.status(500).json({ error: 'No se pudo cargar el catálogo Pokémon.' })
  }
})

app.post('/api/admin/pokemon/inventory', requireAdmin, async (request, response) => {
  const uuid = typeof request.body?.uuid === 'string'
    ? request.body.uuid.trim()
    : ''
  const foil = request.body?.foil
  const quantity = request.body?.quantity
  let barcode
  try {
    barcode = parseBarcode(request.body?.barcode)
  } catch (error) {
    response.status(error.status).json({ error: error.message })
    return
  }
  if (
    !uuid ||
    uuid.length > 100 ||
    typeof foil !== 'boolean' ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0 ||
    quantity > 1000000
  ) {
    response.status(400).json({
      error: 'Selecciona una variante y una cantidad entera entre 0 y 1,000,000.',
    })
    return
  }

  try {
    const catalogResult = await pool.query(
      `
        SELECT CASE WHEN $2::boolean THEN foil_price ELSE market_price END AS reference_price
        FROM public.pokemon_cards
        WHERE game = 'pokemon' AND uuid = $1
      `,
      [uuid, foil],
    )
    if (catalogResult.rows.length === 0) {
      response.status(404).json({ error: 'No se encontró la carta Pokémon en el catálogo sincronizado.' })
      return
    }
    if (catalogResult.rows[0].reference_price === null && quantity > 0) {
      response.status(409).json({ error: 'La variante no tiene precio de referencia disponible en JustTCG.' })
      return
    }

    const result = await pool.query(
      `
        INSERT INTO public.pokemon_inventory (
          game, uuid, card_id, name, set_id, set_name, number, tcgplayer_id,
          image_url, mtgjson_id, scryfall_id, rarity, details, variants, market_price,
          foil_price, foil, quantity, barcode
        )
        SELECT
          game, uuid, card_id, name, set_id, set_name, number, tcgplayer_id,
          image_url, mtgjson_id, scryfall_id, rarity, details, variants,
          market_price, foil_price, $2, $3, $4
        FROM public.pokemon_cards
        WHERE game = 'pokemon' AND uuid = $1
          AND (CASE WHEN $2 THEN foil_price ELSE market_price END IS NOT NULL OR $3 = 0)
        ON CONFLICT (game, uuid, foil) DO UPDATE
        SET card_id = EXCLUDED.card_id,
          name = EXCLUDED.name,
          set_id = EXCLUDED.set_id,
          set_name = EXCLUDED.set_name,
          number = EXCLUDED.number,
          tcgplayer_id = EXCLUDED.tcgplayer_id,
          image_url = EXCLUDED.image_url,
          mtgjson_id = EXCLUDED.mtgjson_id,
          scryfall_id = EXCLUDED.scryfall_id,
          rarity = EXCLUDED.rarity,
          details = EXCLUDED.details,
          variants = EXCLUDED.variants,
          market_price = EXCLUDED.market_price,
          foil_price = EXCLUDED.foil_price,
          quantity = EXCLUDED.quantity,
          barcode = EXCLUDED.barcode,
          updated_at = CURRENT_TIMESTAMP
        RETURNING id, uuid, foil, market_price, foil_price, quantity, barcode
      `,
      [uuid, foil, quantity, barcode],
    )
    if (!result.rows[0]) {
      response.status(409).json({ error: 'La variante no tiene precio de referencia disponible en JustTCG.' })
      return
    }
    response.status(201).json({ item: result.rows[0] })
  } catch (error) {
    console.error('Pokémon inventory update failed:', error.message)
    response.status(500).json({ error: 'No se pudieron guardar las existencias Pokémon.' })
  }
})

app.get('/api/admin/magic/catalog', requireAdmin, async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search

  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({ error: 'Usa una página y límite válidos y una búsqueda de hasta 100 caracteres.' })
    return
  }

  const searchPattern = search.trim() ? `%${search.trim()}%` : null
  const offset = (page - 1) * limit
  try {
    const [countResult, cardsResult] = await Promise.all([
      pool.query(
        `
          SELECT COUNT(*)::int AS total
          FROM public.magic_cards AS card
          WHERE card.tcg = 'Magic'
            AND (
              $1::text IS NULL
              OR card.name ILIKE $1
              OR card.set_name ILIKE $1
              OR card.collector_number ILIKE $1
              OR card.rarity ILIKE $1
            )
        `,
        [searchPattern],
      ),
      pool.query(
        `
          SELECT
            card.external_id,
            card.name,
            card.set_name,
            card.collector_number,
            card.rarity,
            card.image_url,
            card.image_small_url,
            card.image_normal_url,
            card.image_large_url,
            card.market_price,
            card.foil_price,
            normal_inventory.id AS normal_inventory_id,
            normal_inventory.quantity AS normal_quantity,
            normal_inventory.barcode AS normal_barcode,
            foil_inventory.id AS foil_inventory_id,
            foil_inventory.quantity AS foil_quantity,
            foil_inventory.barcode AS foil_barcode
          FROM public.magic_cards AS card
          LEFT JOIN public.magic_inventory AS normal_inventory
            ON normal_inventory.tcg = card.tcg
              AND normal_inventory.external_id = card.external_id
              AND normal_inventory.foil = FALSE
          LEFT JOIN public.magic_inventory AS foil_inventory
            ON foil_inventory.tcg = card.tcg
              AND foil_inventory.external_id = card.external_id
              AND foil_inventory.foil = TRUE
          WHERE card.tcg = 'Magic'
            AND (
              $1::text IS NULL
              OR card.name ILIKE $1
              OR card.set_name ILIKE $1
              OR card.collector_number ILIKE $1
              OR card.rarity ILIKE $1
            )
          ORDER BY card.name, card.set_name, card.collector_number
          LIMIT $2 OFFSET $3
        `,
        [searchPattern, limit, offset],
      ),
    ])
    response.json({
      items: cardsResult.rows,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Magic catalog query failed:', error.message)
    response.status(500).json({ error: 'No se pudo cargar el catálogo de Magic.' })
  }
})

app.post('/api/admin/magic/inventory', requireAdmin, async (request, response) => {
  const externalId = typeof request.body?.externalId === 'string'
    ? request.body.externalId.trim()
    : ''
  const foil = request.body?.foil
  const quantity = request.body?.quantity
  let barcode
  try {
    barcode = parseBarcode(request.body?.barcode)
  } catch (error) {
    response.status(error.status).json({ error: error.message })
    return
  }
  if (
    !externalId ||
    externalId.length > 100 ||
    typeof foil !== 'boolean' ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0 ||
    quantity > 1000000
  ) {
    response.status(400).json({
      error: 'Selecciona una variante y una cantidad entera entre 0 y 1,000,000.',
    })
    return
  }

  try {
    const catalogResult = await pool.query(
      `
        SELECT CASE WHEN $2::boolean THEN foil_price ELSE market_price END AS reference_price
        FROM public.magic_cards
        WHERE tcg = 'Magic' AND external_id = $1
      `,
      [externalId, foil],
    )
    if (catalogResult.rows.length === 0) {
      response.status(404).json({ error: 'No se encontró la carta Magic en el catálogo sincronizado.' })
      return
    }
    if (catalogResult.rows[0].reference_price === null && quantity > 0) {
      response.status(409).json({ error: 'La variante no tiene precio de referencia disponible en Scryfall.' })
      return
    }

    const result = await pool.query(
      `
        INSERT INTO public.magic_inventory (
          tcg, external_id, name, card_name, set_code, expansion, set_name,
          collector_number, series, rarity, mana_cost, type_line, oracle_text,
          power, toughness, colors, color_identity, keywords, image_url,
          image_small_url, image_normal_url, image_large_url, scryfall_uri,
          released_at, market_price, foil_price, foil, quantity, barcode, updated_at
        )
        SELECT
          tcg, external_id, name, card_name, set_code, expansion, set_name,
          collector_number, series, rarity, mana_cost, type_line, oracle_text,
          power, toughness, colors, color_identity, keywords, image_url,
          image_small_url, image_normal_url, image_large_url, scryfall_uri,
          released_at, market_price, foil_price, $2, $3, $4, CURRENT_TIMESTAMP
        FROM public.magic_cards
        WHERE tcg = 'Magic'
          AND external_id = $1
          AND (CASE WHEN $2 THEN foil_price ELSE market_price END IS NOT NULL OR $3 = 0)
        ON CONFLICT (tcg, external_id, foil) DO UPDATE
        SET name = EXCLUDED.name,
          card_name = EXCLUDED.card_name,
          set_code = EXCLUDED.set_code,
          expansion = EXCLUDED.expansion,
          set_name = EXCLUDED.set_name,
          collector_number = EXCLUDED.collector_number,
          series = EXCLUDED.series,
          rarity = EXCLUDED.rarity,
          mana_cost = EXCLUDED.mana_cost,
          type_line = EXCLUDED.type_line,
          oracle_text = EXCLUDED.oracle_text,
          power = EXCLUDED.power,
          toughness = EXCLUDED.toughness,
          colors = EXCLUDED.colors,
          color_identity = EXCLUDED.color_identity,
          keywords = EXCLUDED.keywords,
          image_url = EXCLUDED.image_url,
          image_small_url = EXCLUDED.image_small_url,
          image_normal_url = EXCLUDED.image_normal_url,
          image_large_url = EXCLUDED.image_large_url,
          scryfall_uri = EXCLUDED.scryfall_uri,
          released_at = EXCLUDED.released_at,
          market_price = EXCLUDED.market_price,
          foil_price = EXCLUDED.foil_price,
          quantity = EXCLUDED.quantity,
          barcode = EXCLUDED.barcode,
          updated_at = CURRENT_TIMESTAMP
        RETURNING id, external_id, foil, market_price, foil_price, quantity, barcode
      `,
      [externalId, foil, quantity, barcode],
    )
    if (!result.rows[0]) {
      response.status(409).json({ error: 'La variante no tiene precio de referencia disponible en Scryfall.' })
      return
    }
    response.status(201).json({ item: result.rows[0] })
  } catch (error) {
    console.error('Magic inventory update failed:', error.message)
    response.status(500).json({ error: 'No se pudieron guardar las existencias Magic.' })
  }
})

app.get('/api/sealed-products', async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search
  const category = request.query.category === undefined ? '' : request.query.category
  const requestedTcg = request.query.tcg === undefined ? '' : request.query.tcg

  if (
    page === null
    || limit === null
    || typeof search !== 'string'
    || search.length > 100
    || (category !== '' && category !== 'commander')
    || (requestedTcg !== '' && requestedTcg !== 'magic' && requestedTcg !== 'pokemon')
  ) {
    response.status(400).json({
      error: 'Use positive page and limit values, a search up to 100 characters, and supported category and TCG filters.',
    })
    return
  }

  const tcg = category === 'commander' ? 'magic' : requestedTcg
  const queryParameters = []
  let whereClause = 'WHERE inventory.active = TRUE AND catalog.source_active = TRUE'
  const searchConditions = buildSearchConditions(
    search,
    [
      'catalog.name',
      'catalog.tcg_name',
      'catalog.set_name',
      'catalog.product_type',
      'catalog.description',
    ],
    queryParameters,
  )
  if (searchConditions) {
    whereClause += ` AND ${searchConditions}`
  }
  if (category === 'commander') {
    queryParameters.push('%Commander Deck%')
    whereClause += ` AND catalog.description ILIKE $${queryParameters.length}`
  }
  if (tcg) {
    queryParameters.push(tcg === 'pokemon' ? 'pokemon' : '1')
    whereClause += ` AND catalog.tcg = $${queryParameters.length}`
  }

  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit

  try {
    const [countResult, productsResult] = await Promise.all([
      pool.query(
        `
          SELECT COUNT(*)::int AS total
          FROM public.tcg_sealed_inventory AS inventory
          JOIN public.tcg_sealed_catalog AS catalog ON catalog.id = inventory.catalog_id
          ${whereClause}
        `,
        queryParameters,
      ),
      pool.query(
        `
          SELECT
            inventory.id,
            'sealed'::text AS inventory_type,
            inventory.tcg,
            catalog.tcg_name,
            catalog.name,
            catalog.set_name,
            catalog.product_type,
            catalog.description,
            catalog.image_url,
            inventory.price_mxn,
            inventory.quantity,
            inventory.barcode
          FROM public.tcg_sealed_inventory AS inventory
          JOIN public.tcg_sealed_catalog AS catalog ON catalog.id = inventory.catalog_id
          ${whereClause}
          ORDER BY inventory.updated_at DESC, inventory.id DESC
          LIMIT $${limitParameter}
          OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])

    response.json({
      items: productsResult.rows,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Sealed product inventory query failed:', error.message)
    response.status(500).json({ error: 'Unable to load sealed product inventory.' })
  }
})

app.get('/api/admin/tcg/categories', requireAdmin, async (_request, response) => {
  try {
    response.json({ categories: await tcgCsv.getCategories() })
  } catch (error) {
    respondTcgError(response, error, 'TCGCSV categories lookup failed', 'No se pudieron cargar las categorías de TCGCSV.')
  }
})

app.get('/api/admin/tcg/catalog/sync-status', requireAdmin, async (_request, response) => {
  try {
    const result = await pool.query(
      `
        SELECT last_synced_at, product_count, group_count
        FROM public.tcg_catalog_sync
        WHERE category_id = '1'
      `,
    )
    const lastSync = result.rows[0]
    response.json({
      sync: {
        ...tcgCatalogSyncState,
        lastSyncedAt: lastSync?.last_synced_at || null,
        lastProductCount: lastSync?.product_count ?? null,
        lastGroupCount: lastSync?.group_count ?? null,
      },
    })
  } catch (error) {
    console.error('TCGCSV catalog sync status query failed:', error.message)
    response.status(500).json({ error: 'No se pudo consultar la sincronización del catálogo.' })
  }
})

app.post('/api/admin/tcg/catalog/sync', requireAdmin, (_request, response) => {
  const started = startTcgCatalogSync(true)
  response.status(started ? 202 : 200).json({ sync: tcgCatalogSyncState })
})

app.get('/api/admin/cashiers', requireAdmin, async (request, response) => {
  const search = request.query.search === undefined ? '' : request.query.search
  if (typeof search !== 'string' || search.length > 100) {
    response.status(400).json({ error: 'La búsqueda no puede superar 100 caracteres.' })
    return
  }

  const searchPattern = `%${search.trim()}%`
  try {
    const result = await pool.query(
      `
        SELECT id, username, full_name, email, role
        FROM public.users
        WHERE role IN ('cliente', 'cashier')
          AND is_active = TRUE
          AND (
            $1 = '%%'
            OR username ILIKE $1
            OR full_name ILIKE $1
            OR COALESCE(email, '') ILIKE $1
          )
        ORDER BY CASE WHEN role = 'cashier' THEN 0 ELSE 1 END, full_name, id
        LIMIT 50
      `,
      [searchPattern],
    )
    response.json({ items: result.rows })
  } catch (error) {
    console.error('Cashier list lookup failed:', error.message)
    response.status(500).json({ error: 'No se pudieron cargar los usuarios autorizables.' })
  }
})

app.post('/api/admin/cashiers/:userId', requireAdmin, async (request, response) => {
  const userId = parsePageParameter(request.params.userId, null, Number.MAX_SAFE_INTEGER)
  const enabled = request.body?.enabled
  if (userId === null || typeof enabled !== 'boolean') {
    response.status(400).json({ error: 'El usuario y el estado de autorización deben ser válidos.' })
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const userResult = await client.query(
      `
        SELECT id FROM public.users
        WHERE id = $1 AND role IN ('cliente', 'cashier') AND is_active = TRUE
        FOR UPDATE
      `,
      [userId],
    )
    if (!userResult.rows[0]) {
      await client.query('ROLLBACK')
      response.status(404).json({ error: 'No se encontró una cuenta activa autorizable.' })
      return
    }
    if (!enabled) {
      const registerResult = await client.query(
        `
          SELECT id FROM public.cash_register_sessions
          WHERE cashier_user_id = $1 AND status = 'open'
          FOR UPDATE
        `,
        [userId],
      )
      if (registerResult.rows[0]) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'Cierra la caja abierta antes de revocar el acceso de cajero.' })
        return
      }
    }
    const result = await client.query(
      `
        UPDATE public.users
        SET role = $2
        WHERE id = $1
        RETURNING id, username, full_name, email, role
      `,
      [userId, enabled ? 'cashier' : 'cliente'],
    )
    await client.query('COMMIT')
    response.json({ user: result.rows[0] })
  } catch (error) {
    await client.query('ROLLBACK')
    console.error('Cashier authorization update failed:', error.message)
    response.status(500).json({ error: 'No se pudo actualizar la autorización de caja.' })
  } finally {
    client.release()
  }
})

app.get('/api/admin/accessories', requireAdmin, async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search
  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({ error: 'La página, el límite o la búsqueda no son válidos.' })
    return
  }

  const queryParameters = []
  const searchConditions = buildSearchConditions(
    search,
    ['inventory.name', 'inventory.description', 'inventory.sku'],
    queryParameters,
  )
  const whereClause = searchConditions ? `WHERE ${searchConditions}` : ''
  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit
  try {
    const [countResult, productsResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM public.accessories_inventory AS inventory ${whereClause}`,
        queryParameters,
      ),
      pool.query(
        `
          SELECT id, sku, name, description, image_url, barcode, price_mxn, quantity, active
          FROM public.accessories_inventory AS inventory
          ${whereClause}
          ORDER BY inventory.name, inventory.id
          LIMIT $${limitParameter} OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])
    response.json({
      items: productsResult.rows,
      page,
      limit,
      total: countResult.rows[0].total,
    })
  } catch (error) {
    console.error('Accessory inventory lookup failed:', error.message)
    response.status(500).json({ error: 'No se pudo cargar el inventario de accesorios.' })
  }
})

app.post('/api/admin/accessories', requireAdmin, async (request, response) => {
  try {
    const accessory = parseAccessoryInput(request.body)
    const result = await pool.query(
      `
        INSERT INTO public.accessories_inventory (
          sku, name, description, image_url, barcode, price_mxn, quantity, active
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, sku, name, description, image_url, barcode, price_mxn, quantity, active
      `,
      [
        accessory.sku,
        accessory.name,
        accessory.description,
        accessory.imageUrl,
        accessory.barcode,
        accessory.priceMxn,
        accessory.quantity,
        accessory.active,
      ],
    )
    response.status(201).json({ item: result.rows[0] })
  } catch (error) {
    if (error.code === '23505') {
      response.status(409).json({ error: 'Ya existe un accesorio con ese SKU.' })
      return
    }
    respondTcgError(response, error, 'Accessory creation failed', 'No se pudo guardar el accesorio.')
  }
})

app.put('/api/admin/accessories/:id', requireAdmin, async (request, response) => {
  const id = parsePageParameter(request.params.id, null, Number.MAX_SAFE_INTEGER)
  if (id === null) {
    response.status(400).json({ error: 'El identificador del accesorio no es válido.' })
    return
  }
  try {
    const accessory = parseAccessoryInput(request.body)
    const result = await pool.query(
      `
        UPDATE public.accessories_inventory
        SET sku = $2, name = $3, description = $4, image_url = $5, barcode = $6,
          price_mxn = $7, quantity = $8, active = $9, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING id, sku, name, description, image_url, barcode, price_mxn, quantity, active
      `,
      [
        id,
        accessory.sku,
        accessory.name,
        accessory.description,
        accessory.imageUrl,
        accessory.barcode,
        accessory.priceMxn,
        accessory.quantity,
        accessory.active,
      ],
    )
    if (!result.rows[0]) {
      response.status(404).json({ error: 'No se encontró el accesorio.' })
      return
    }
    response.json({ item: result.rows[0] })
  } catch (error) {
    if (error.code === '23505') {
      response.status(409).json({ error: 'Ya existe un accesorio con ese SKU.' })
      return
    }
    respondTcgError(response, error, 'Accessory update failed', 'No se pudo actualizar el accesorio.')
  }
})

app.get('/api/admin/tcg/catalog', requireAdmin, async (request, response) => {
  const page = parsePageParameter(request.query.page, 1, maxPageNumber)
  const limit = parsePageParameter(request.query.limit, defaultPageSize, maxPageSize)
  const search = request.query.search === undefined ? '' : request.query.search

  if (page === null || limit === null || typeof search !== 'string' || search.length > 100) {
    response.status(400).json({
      error: 'Usa página y límite positivos y una búsqueda de hasta 100 caracteres.',
    })
    return
  }

  const queryParameters = []
  const searchConditions = buildSearchConditions(
    search,
    [
      'catalog.name',
      'catalog.tcg_name',
      'catalog.set_name',
      'catalog.product_type',
      'catalog.external_product_id::text',
      'catalog.description',
    ],
    queryParameters,
    true,
  )
  const whereClause = searchConditions ? `WHERE ${searchConditions}` : ''
  const limitParameter = queryParameters.length + 1
  const offsetParameter = queryParameters.length + 2
  const offset = (page - 1) * limit

  try {
    const [countResult, productsResult] = await Promise.all([
      pool.query(
        `
          SELECT COUNT(*)::int AS total
          FROM public.tcg_sealed_catalog AS catalog
          ${whereClause}
        `,
        queryParameters,
      ),
      pool.query(
        `
          SELECT
            catalog.id,
            catalog.tcg,
            catalog.tcg_name,
            catalog.external_product_id,
            catalog.group_id,
            catalog.group_name,
            catalog.name,
            catalog.set_name,
            catalog.product_type,
            catalog.description,
            catalog.image_url,
            catalog.product_url,
            catalog.market_price_usd,
            catalog.source_active,
            inventory.id AS inventory_id,
            inventory.price_mxn,
            inventory.quantity,
            inventory.barcode,
            inventory.active
          FROM public.tcg_sealed_catalog AS catalog
          LEFT JOIN public.tcg_sealed_inventory AS inventory
            ON inventory.catalog_id = catalog.id
          ${whereClause}
          ORDER BY catalog.tcg_name, catalog.name, catalog.id
          LIMIT $${limitParameter}
          OFFSET $${offsetParameter}
        `,
        [...queryParameters, limit, offset],
      ),
    ])
    response.json({
      items: productsResult.rows,
      total: countResult.rows[0].total,
      page,
      limit,
    })
  } catch (error) {
    console.error('Sealed product catalog query failed:', error.message)
    response.status(500).json({ error: 'No se pudo cargar el catálogo de productos sellados.' })
  }
})

app.post('/api/admin/tcg/catalog', requireAdmin, async (request, response) => {
  try {
    const product = parseCatalogInput(request.body)
    const categories = await tcgCsv.getCategories()
    const category = categories.find((item) => item.id === product.tcg)
    if (!category) {
      throw new TcgRequestError(400, 'Selecciona una categoría de TCGCSV válida.')
    }

    const result = await pool.query(
      `
        INSERT INTO public.tcg_sealed_catalog (
          tcg, tcg_name, name, set_name, product_type, description, image_url
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, tcg, tcg_name, name, set_name, product_type, description, image_url
      `,
      [
        category.id,
        category.name,
        product.name,
        product.setName,
        product.productType,
        product.description,
        product.imageUrl,
      ],
    )
    response.status(201).json({ item: result.rows[0] })
  } catch (error) {
    respondTcgError(response, error, 'Sealed product catalog creation failed', 'No se pudo guardar el producto en el catálogo.')
  }
})

app.post('/api/admin/tcg/catalog/:id', requireAdmin, async (request, response) => {
  const id = parsePageParameter(request.params.id, null, Number.MAX_SAFE_INTEGER)
  if (id === null) {
    response.status(400).json({ error: 'El identificador del producto no es válido.' })
    return
  }

  try {
    const product = parseCatalogInput(request.body)
    const categories = await tcgCsv.getCategories()
    const category = categories.find((item) => item.id === product.tcg)
    if (!category) {
      throw new TcgRequestError(400, 'Selecciona una categoría de TCGCSV válida.')
    }

    const result = await pool.query(
      `
        UPDATE public.tcg_sealed_catalog
        SET tcg = $2, tcg_name = $3, name = $4, set_name = $5,
          product_type = $6, description = $7, image_url = $8,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND external_product_id IS NULL
        RETURNING id, tcg, tcg_name, name, set_name, product_type, description, image_url
      `,
      [
        id,
        category.id,
        category.name,
        product.name,
        product.setName,
        product.productType,
        product.description,
        product.imageUrl,
      ],
    )
    if (!result.rows[0]) {
      response.status(404).json({ error: 'No se encontró el producto del catálogo.' })
      return
    }
    response.json({ item: result.rows[0] })
  } catch (error) {
    respondTcgError(response, error, 'Sealed product catalog update failed', 'No se pudo actualizar el producto del catálogo.')
  }
})

app.get('/api/admin/tcg/inventory', requireAdmin, async (_request, response) => {
  try {
    const result = await pool.query(
      `
        SELECT
          inventory.id,
          inventory.catalog_id,
          inventory.tcg,
          catalog.tcg_name,
          catalog.name,
          catalog.set_name,
          catalog.product_type,
          catalog.image_url,
          inventory.price_mxn,
          inventory.quantity,
          inventory.barcode,
          inventory.active
        FROM public.tcg_sealed_inventory AS inventory
        JOIN public.tcg_sealed_catalog AS catalog ON catalog.id = inventory.catalog_id
        ORDER BY inventory.updated_at DESC, inventory.id DESC
      `,
    )
    response.json({ items: result.rows })
  } catch (error) {
    console.error('Sealed product inventory admin query failed:', error.message)
    response.status(500).json({ error: 'No se pudo cargar el inventario de productos sellados.' })
  }
})

app.post('/api/admin/tcg/inventory', requireAdmin, async (request, response) => {
  try {
    const { catalogId, priceMxn, quantity, barcode } = parseInventoryInput(request.body)
    const result = await pool.query(
      `
        INSERT INTO public.tcg_sealed_inventory (catalog_id, tcg, price_mxn, quantity, barcode)
        SELECT id, tcg, $2, $3, $4
        FROM public.tcg_sealed_catalog
        WHERE id = $1
        ON CONFLICT (catalog_id) DO UPDATE
        SET price_mxn = EXCLUDED.price_mxn,
          quantity = EXCLUDED.quantity,
          barcode = EXCLUDED.barcode,
          active = TRUE,
          updated_at = CURRENT_TIMESTAMP
        RETURNING id, catalog_id, tcg, price_mxn, quantity, barcode, active
      `,
      [catalogId, priceMxn, quantity, barcode],
    )
    if (!result.rows[0]) {
      response.status(404).json({ error: 'No se encontró el producto del catálogo.' })
      return
    }
    response.status(201).json({ item: result.rows[0] })
  } catch (error) {
    respondTcgError(response, error, 'Sealed product inventory update failed', 'No se pudo guardar el inventario del producto.')
  }
})

app.post('/api/admin/tcg/inventory/:id/availability', requireAdmin, async (request, response) => {
  const id = parsePageParameter(request.params.id, null, Number.MAX_SAFE_INTEGER)
  if (id === null || typeof request.body?.active !== 'boolean') {
    response.status(400).json({ error: 'El identificador y el estado del producto deben ser válidos.' })
    return
  }

  try {
    const result = await pool.query(
      `
        UPDATE public.tcg_sealed_inventory
        SET active = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING id, active
      `,
      [id, request.body.active],
    )
    if (!result.rows[0]) {
      response.status(404).json({ error: 'No se encontró el producto en inventario.' })
      return
    }
    response.json({ item: result.rows[0] })
  } catch (error) {
    console.error('Sealed product availability update failed:', error.message)
    response.status(500).json({ error: 'No se pudo actualizar la disponibilidad del producto.' })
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

const tcgCatalogSyncInterval = setInterval(
  () => startTcgCatalogSync(false),
  24 * 60 * 60 * 1000,
)
tcgCatalogSyncInterval.unref()
startTcgCatalogSync(false)

function refreshPokemonCatalogIfDue() {
  if (pokemonCatalog.isConfigured) {
    startPokemonCatalogSync({ dueOnly: true })
  }
}

const pokemonCatalogSyncInterval = setInterval(
  refreshPokemonCatalogIfDue,
  60 * 60 * 1000,
)
pokemonCatalogSyncInterval.unref()
refreshPokemonCatalogIfDue()

function shutdown() {
  clearInterval(reservationCleanupInterval)
  clearInterval(magicCatalogSyncInterval)
  clearInterval(tcgCatalogSyncInterval)
  clearInterval(pokemonCatalogSyncInterval)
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
