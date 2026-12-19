const tcgCsvBaseUrl = 'https://tcgcsv.com'
const magicCategoryId = 1
const catalogSyncLock = '9510173257'
const requestRetryLimit = 3
const groupDelayMs = 100
const catalogColumns = [
  'tcg',
  'tcg_name',
  'external_product_id',
  'group_id',
  'category_id',
  'group_name',
  'name',
  'set_name',
  'product_type',
  'description',
  'image_url',
  'product_url',
  'market_price_usd',
  'source_updated_at',
  'last_seen_at',
]
const sealedProductPattern =
  /\b(booster|commander deck|starter deck|theme deck|bundle|fat pack|prerelease kit|pre-release kit|tournament pack|gift box|case of|sealed case|starter kit|welcome deck|elite trainer box|\betb\b)\b/i
const nonSealedProductPattern =
  /\b(deck box|storage box|playmat|sleeves|binder|card box|token)\b/i

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const price = Number(value)
  return Number.isFinite(price) && price >= 0 ? price.toFixed(2) : null
}

function normalizeTimestamp(value) {
  if (typeof value !== 'string') return null
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? null : timestamp
}

function normalizeExternalUrl(value, expectedHost) {
  if (typeof value !== 'string') return null

  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.hostname !== expectedHost) return null
    return url.toString()
  } catch {
    return null
  }
}

function getExtendedValue(product, fieldNames) {
  const names = new Set(fieldNames.map((name) => name.toLowerCase()))
  const fields = Array.isArray(product.extendedData) ? product.extendedData : []
  const field = fields.find((item) => (
    typeof item?.name === 'string' && names.has(item.name.toLowerCase())
  ))
  return typeof field?.value === 'string' ? field.value : ''
}

function isSealedProduct(product) {
  if (!product || typeof product.name !== 'string') return false

  const extendedNames = new Set(
    Array.isArray(product.extendedData)
      ? product.extendedData
        .map((field) => (typeof field?.name === 'string' ? field.name.toLowerCase() : ''))
      : [],
  )
  if (extendedNames.has('rarity') || extendedNames.has('number')) return false
  if (nonSealedProductPattern.test(product.name)) return false

  return extendedNames.has('upc') || sealedProductPattern.test(product.name)
}

function getSealedProductType(name) {
  if (/\bbooster box\b|\bdisplay\b|\bcase of\b|\bsealed case\b/i.test(name)) return 'Booster Box'
  if (/\bbooster\b/i.test(name)) return 'Booster Pack'
  if (/\bcommander deck\b|\bstarter deck\b|\btheme deck\b|\bwelcome deck\b|\bdeck\b/i.test(name)) {
    return 'Deck'
  }
  if (/\bbundle\b|\bfat pack\b|\bgift box\b/i.test(name)) return 'Bundle'
  if (/\bprerelease kit\b|\bpre-release kit\b|\bstarter kit\b/i.test(name)) return 'Kit'
  if (/\bcase\b/i.test(name)) return 'Case'
  if (/\belite trainer box\b|\betb\b/i.test(name)) return 'Elite Trainer Box'
  return 'Sellado'
}

function cleanDescription(product) {
  const value = getExtendedValue(product, ['OracleText', 'Description'])
  if (!value) return null
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000) || null
}

function mapMarketPrices(priceRows) {
  const marketPrices = new Map()
  for (const item of priceRows) {
    if (!Number.isSafeInteger(item?.productId)) continue
    const price = normalizePrice(item.marketPrice)
    if (price === null) continue
    if (
      !marketPrices.has(item.productId) ||
      (typeof item.subTypeName === 'string' && item.subTypeName.toLowerCase() === 'normal')
    ) {
      marketPrices.set(item.productId, price)
    }
  }
  return marketPrices
}

function mapSealedProduct(product, group, category, marketPrices, syncedAt) {
  if (!Number.isSafeInteger(product.productId) || !Number.isSafeInteger(group.groupId)) {
    throw new TcgCsvError('TCGCSV devolvió un producto o grupo sin un identificador válido.')
  }

  return [
    String(category.id),
    category.name,
    product.productId,
    group.groupId,
    category.numericId,
    group.name,
    product.name.trim().slice(0, 255),
    group.name.slice(0, 255),
    getSealedProductType(product.name),
    cleanDescription(product),
    normalizeExternalUrl(product.imageUrl, 'tcgplayer-cdn.tcgplayer.com'),
    normalizeExternalUrl(product.url, 'www.tcgplayer.com'),
    marketPrices.get(product.productId) || null,
    normalizeTimestamp(product.modifiedOn),
    syncedAt,
  ]
}

export class TcgCsvError extends Error {
  constructor(message) {
    super(message)
    this.status = 502
  }
}

export class TcgCsvClient {
  constructor({
    fetchImplementation = fetch,
    now = () => Date.now(),
  } = {}) {
    this.fetch = fetchImplementation
    this.now = now
    this.categoriesCache = null
    this.categoriesCacheExpiresAt = 0
    this.categoriesRequest = null
  }

  async fetchResults(path) {
    const url = new URL(path, tcgCsvBaseUrl).toString()
    for (let attempt = 0; attempt <= requestRetryLimit; attempt += 1) {
      let response
      try {
        response = await this.fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'TheBaseWeb catalog sync',
          },
          signal: AbortSignal.timeout(20000),
        })
      } catch (error) {
        if (attempt === requestRetryLimit) {
          throw new TcgCsvError(`TCGCSV no respondió: ${error.message}`)
        }
        await wait(500 * (2 ** attempt))
        continue
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt === requestRetryLimit) {
          throw new TcgCsvError(`TCGCSV respondió con HTTP ${response.status} después de varios intentos.`)
        }
        const retryAfter = Number(response.headers?.get?.('retry-after'))
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 60_000)
          : 500 * (2 ** attempt)
        await wait(delay)
        continue
      }

      if (!response.ok) {
        throw new TcgCsvError(`TCGCSV rechazó la consulta con HTTP ${response.status}.`)
      }

      let data
      try {
        data = await response.json()
      } catch {
        throw new TcgCsvError('TCGCSV devolvió una respuesta JSON inválida.')
      }
      if (data?.success !== true || !Array.isArray(data.results)) {
        throw new TcgCsvError('TCGCSV devolvió un catálogo con formato inválido.')
      }
      return data
    }

    throw new TcgCsvError('No se pudo completar la consulta a TCGCSV.')
  }

  async getCategories() {
    if (this.categoriesCache && this.categoriesCacheExpiresAt > this.now()) {
      return this.categoriesCache
    }

    if (!this.categoriesRequest) {
      this.categoriesRequest = this.fetchResults('/tcgplayer/categories')
        .then((data) => {
          const magic = data.results.find((category) => category.categoryId === magicCategoryId)
          if (!magic || typeof magic.displayName !== 'string') {
            throw new TcgCsvError('TCGCSV no devolvió la categoría Magic.')
          }
          const categories = [{
            id: String(magic.categoryId),
            name: magic.displayName,
            numericId: magic.categoryId,
          }]
          this.categoriesCache = categories
          this.categoriesCacheExpiresAt = this.now() + 60 * 60 * 1000
          return categories
        })
        .finally(() => {
          this.categoriesRequest = null
        })
    }

    return this.categoriesRequest
  }

  async getGroups(categoryId) {
    return this.fetchResults(`/tcgplayer/${categoryId}/groups`)
  }

  async getProducts(categoryId, groupId) {
    return this.fetchResults(`/tcgplayer/${categoryId}/${groupId}/products`)
  }

  async getPrices(categoryId, groupId) {
    return this.fetchResults(`/tcgplayer/${categoryId}/${groupId}/prices`)
  }
}

async function upsertProducts(client, products) {
  const batchSize = 200
  for (let start = 0; start < products.length; start += batchSize) {
    const batch = products.slice(start, start + batchSize)
    const values = []
    const rowPlaceholders = batch.map((product) => {
      const placeholders = product.map((value) => {
        values.push(value)
        return `$${values.length}`
      })
      return `(${placeholders.join(', ')}, TRUE, CURRENT_TIMESTAMP)`
    })
    const assignments = catalogColumns
      .filter((column) => column !== 'tcg' && column !== 'external_product_id')
      .map((column) => `${column} = EXCLUDED.${column}`)
    assignments.push('source_active = TRUE', 'updated_at = CURRENT_TIMESTAMP')

    await client.query(
      `
        INSERT INTO public.tcg_sealed_catalog (
          ${catalogColumns.join(', ')}, source_active, updated_at
        )
        VALUES ${rowPlaceholders.join(', ')}
        ON CONFLICT (tcg, external_product_id)
          WHERE external_product_id IS NOT NULL
        DO UPDATE SET ${assignments.join(', ')}
      `,
      values,
    )
  }
}

export async function syncTcgCsvCatalog(
  pool,
  {
    tcgCsv = new TcgCsvClient(),
    force = false,
    onProgress = () => {},
    now = () => new Date(),
  } = {},
) {
  const client = await pool.connect()
  let lockAcquired = false

  try {
    const lockResult = await client.query(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [catalogSyncLock],
    )
    lockAcquired = lockResult.rows[0]?.locked === true
    if (!lockAcquired) {
      return { status: 'already-running', products: 0, groups: 0 }
    }

    if (!force) {
      const syncState = await client.query(
        `
          SELECT last_synced_at <= CURRENT_TIMESTAMP - INTERVAL '1 month' AS due
          FROM public.tcg_catalog_sync
          WHERE category_id = $1
        `,
        [String(magicCategoryId)],
      )
      if (syncState.rows.length > 0 && !syncState.rows[0].due) {
        return { status: 'not-due', products: 0, groups: 0 }
      }
    }

    const categories = await tcgCsv.getCategories()
    const category = categories.find((item) => item.numericId === magicCategoryId)
    if (!category) throw new TcgCsvError('La categoría Magic no está disponible en TCGCSV.')

    const groupsData = await tcgCsv.getGroups(category.id)
    const groups = groupsData.results
    if (
      groups.length === 0 ||
      (Number.isSafeInteger(groupsData.totalItems) && groupsData.totalItems !== groups.length) ||
      groups.some((group) => (
        !Number.isSafeInteger(group?.groupId) || typeof group?.name !== 'string'
      ))
    ) {
      throw new TcgCsvError('TCGCSV devolvió una lista de grupos incompleta o inválida.')
    }

    const syncedAt = now()
    let importedProducts = 0
    let completedGroups = 0

    for (const group of groups) {
      const [productsData, pricesData] = await Promise.all([
        tcgCsv.getProducts(category.id, group.groupId),
        tcgCsv.getPrices(category.id, group.groupId),
      ])
      if (
        (Number.isSafeInteger(productsData.totalItems)
          && productsData.totalItems !== productsData.results.length)
      ) {
        throw new TcgCsvError(`TCGCSV devolvió productos incompletos para ${group.name}.`)
      }

      const sealedProducts = productsData.results.filter(isSealedProduct)
      const marketPrices = mapMarketPrices(pricesData.results)
      const rowsToUpsert = sealedProducts.map((product) => mapSealedProduct(
        product,
        group,
        category,
        marketPrices,
        syncedAt,
      ))

      if (rowsToUpsert.length > 0) {
        await client.query('BEGIN')
        try {
          await upsertProducts(client, rowsToUpsert)
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }
        importedProducts += rowsToUpsert.length
      }

      completedGroups += 1
      onProgress({
        groupsProcessed: completedGroups,
        groupsTotal: groups.length,
        productsProcessed: importedProducts,
      })
      if (completedGroups < groups.length) await wait(groupDelayMs)
    }

    if (importedProducts === 0) {
      throw new TcgCsvError('No se encontraron productos sellados; no se marcó la sincronización como exitosa.')
    }

    await client.query(
      `
        UPDATE public.tcg_sealed_catalog
        SET source_active = FALSE, updated_at = CURRENT_TIMESTAMP
        WHERE tcg = $1
          AND external_product_id IS NOT NULL
          AND last_seen_at < $2
      `,
      [category.id, syncedAt],
    )
    await client.query(
      `
        INSERT INTO public.tcg_catalog_sync (
          category_id, last_synced_at, product_count, group_count
        )
        VALUES ($1, CURRENT_TIMESTAMP, $2, $3)
        ON CONFLICT (category_id)
        DO UPDATE SET last_synced_at = EXCLUDED.last_synced_at,
          product_count = EXCLUDED.product_count,
          group_count = EXCLUDED.group_count
      `,
      [category.id, importedProducts, groups.length],
    )

    return {
      status: 'updated',
      products: importedProducts,
      groups: groups.length,
    }
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [catalogSyncLock])
      } catch (error) {
        console.error('TCGCSV catalog advisory lock release failed:', error.message)
      }
    }
    client.release()
  }
}
