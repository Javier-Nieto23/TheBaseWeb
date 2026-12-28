const scryfallApiUrl = 'https://api.scryfall.com'
const catalogSyncName = 'scryfall-paper-english'
const catalogSyncLock = '752191024851'
const pageSize = 175
const pageDelayMs = 100
const retryLimit = 4
const cardColumns = [
  'tcg',
  'external_id',
  'name',
  'card_name',
  'set_code',
  'expansion',
  'set_name',
  'collector_number',
  'series',
  'rarity',
  'mana_cost',
  'type_line',
  'oracle_text',
  'power',
  'toughness',
  'colors',
  'color_identity',
  'keywords',
  'image_url',
  'image_small_url',
  'image_normal_url',
  'image_large_url',
  'scryfall_uri',
  'released_at',
  'market_price',
  'foil_price',
]

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const price = Number(value)
  return Number.isFinite(price) && price >= 0 ? price.toFixed(2) : null
}

function getImage(card, size) {
  return card.image_uris?.[size]
    || card.card_faces?.find((face) => face.image_uris?.[size])?.image_uris[size]
    || null
}

function mapScryfallCard(card) {
  if (!card || typeof card.id !== 'string' || typeof card.name !== 'string') {
    throw new Error('Scryfall returned a card without an ID or name.')
  }

  const setCode = card.set || null
  const normalImage = getImage(card, 'normal') || getImage(card, 'large') || getImage(card, 'small')
  const smallImage = getImage(card, 'small') || normalImage
  const largeImage = getImage(card, 'large') || normalImage
  const oracleText = card.oracle_text
    || card.card_faces?.map((face) => face.oracle_text).filter(Boolean).join(' // ')
    || null

  return [
    'Magic',
    card.id,
    card.name,
    card.name,
    setCode,
    setCode,
    card.set_name || setCode,
    card.collector_number || null,
    card.collector_number || null,
    card.rarity || 'unknown',
    card.mana_cost || null,
    card.type_line || null,
    oracleText,
    card.power || null,
    card.toughness || null,
    JSON.stringify(Array.isArray(card.colors) ? card.colors : []),
    JSON.stringify(Array.isArray(card.color_identity) ? card.color_identity : []),
    JSON.stringify(Array.isArray(card.keywords) ? card.keywords : []),
    normalImage,
    smallImage,
    normalImage,
    largeImage,
    card.scryfall_uri || null,
    card.released_at || null,
    normalizePrice(card.prices?.usd),
    normalizePrice(card.prices?.usd_foil),
  ]
}

async function fetchScryfallPage(url, fetchImplementation) {
  for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
    let response
    try {
      response = await fetchImplementation(url, {
        headers: {
          'User-Agent': 'TheBaseWeb/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(20000),
      })
    } catch (error) {
      if (attempt === retryLimit) {
        throw new Error(`Scryfall request failed: ${error.message}`)
      }
      await wait(1000 * (2 ** attempt))
      continue
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === retryLimit) {
        throw new Error(`Scryfall returned HTTP ${response.status} after ${retryLimit + 1} attempts.`)
      }

      const retryAfter = Number(response.headers.get('retry-after'))
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 60_000)
        : 1000 * (2 ** attempt)
      await wait(waitMs)
      continue
    }

    if (!response.ok) {
      const body = (await response.text()).slice(0, 500)
      throw new Error(`Scryfall request failed: HTTP ${response.status} - ${body}`)
    }

    const data = await response.json()
    if (!Array.isArray(data.data)) {
      throw new Error('Scryfall returned an invalid card page.')
    }
    return data
  }

  throw new Error('Scryfall request retries exhausted.')
}

async function upsertScryfallCards(client, cards) {
  if (cards.length === 0) return

  const values = []
  const rows = cards.map((card) => {
    const cardValues = mapScryfallCard(card)
    const placeholders = cardValues.map((value) => {
      values.push(value)
      return `$${values.length}`
    })
    return `(${placeholders.join(', ')}, CURRENT_TIMESTAMP)`
  })

  const assignments = cardColumns
    .slice(2)
    .map((column) => `${column} = EXCLUDED.${column}`)
  assignments.push('updated_at = CURRENT_TIMESTAMP')

  await client.query(
    `
      INSERT INTO public.magic_cards (${cardColumns.join(', ')}, updated_at)
      VALUES ${rows.join(', ')}
      ON CONFLICT (tcg, external_id)
      DO UPDATE SET ${assignments.join(', ')}
    `,
    values,
  )
}

async function syncInventoryPrices(client, cards) {
  const externalIds = cards.map((card) => card.id)
  if (externalIds.length === 0) return

  await client.query(
    `
      UPDATE public.magic_inventory AS inventory
      SET market_price = catalog.market_price,
          foil_price = catalog.foil_price,
          updated_at = CURRENT_TIMESTAMP
      FROM public.magic_cards AS catalog
      WHERE inventory.tcg = catalog.tcg
        AND inventory.external_id = catalog.external_id
        AND catalog.external_id = ANY($1::varchar[])
    `,
    [externalIds],
  )
}

export async function syncMagicCatalog(pool, { fetchImplementation = fetch } = {}) {
  const client = await pool.connect()
  let lockAcquired = false

  try {
    const lockResult = await client.query(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [catalogSyncLock],
    )
    lockAcquired = lockResult.rows[0]?.locked === true
    if (!lockAcquired) {
      return { status: 'already-running', cards: 0, pages: 0 }
    }

    const syncState = await client.query(
      `
        SELECT last_synced_at <= CURRENT_TIMESTAMP - INTERVAL '1 month' AS due
        FROM public.magic_catalog_sync
        WHERE name = $1
      `,
      [catalogSyncName],
    )
    if (syncState.rows.length > 0 && !syncState.rows[0].due) {
      return { status: 'not-due', cards: 0, pages: 0 }
    }

    const searchUrl = new URL(`${scryfallApiUrl}/cards/search`)
    searchUrl.searchParams.set('q', 'game:paper lang:en')
    searchUrl.searchParams.set('order', 'name')
    searchUrl.searchParams.set('per_page', String(pageSize))

    let nextUrl = searchUrl.toString()
    let cardsSynced = 0
    let pagesSynced = 0
    const visitedPages = new Set()

    while (nextUrl) {
      if (visitedPages.has(nextUrl)) {
        throw new Error('Scryfall repeated a pagination URL during catalog sync.')
      }
      visitedPages.add(nextUrl)

      const data = await fetchScryfallPage(nextUrl, fetchImplementation)
      await client.query('BEGIN')
      try {
        await upsertScryfallCards(client, data.data)
        await syncInventoryPrices(client, data.data)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }

      cardsSynced += data.data.length
      pagesSynced += 1
      if (!data.has_more) {
        nextUrl = null
        continue
      }
      if (typeof data.next_page !== 'string') {
        throw new Error('Scryfall indicated more results without a next-page URL.')
      }

      const parsedNextUrl = new URL(data.next_page)
      if (parsedNextUrl.origin !== scryfallApiUrl) {
        throw new Error('Scryfall returned an unexpected pagination URL.')
      }
      nextUrl = parsedNextUrl.toString()
      await wait(pageDelayMs)
    }

    await client.query(
      `
        INSERT INTO public.magic_catalog_sync (name, last_synced_at)
        VALUES ($1, CURRENT_TIMESTAMP)
        ON CONFLICT (name)
        DO UPDATE SET last_synced_at = EXCLUDED.last_synced_at
      `,
      [catalogSyncName],
    )

    return { status: 'updated', cards: cardsSynced, pages: pagesSynced }
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [catalogSyncLock])
      } catch (error) {
        console.error('Magic catalog advisory lock release failed:', error.message)
      }
    }
    client.release()
  }
}
