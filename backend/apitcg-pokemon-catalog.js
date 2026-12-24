import { AbstractCardCatalog } from './abstract-card-catalog.js'

const productsApiUrl = 'https://api.apitcg.com/api/products'
const catalogLock = '752191024853'
const scheduleLock = '752191024854'
const syncIntervalMs = 24 * 60 * 60 * 1000
const pageSize = 100
const pageBudget = 25
const pageDelayMs = 250
const retryLimit = 4
const syncName = 'apitcg-pokemon'
const cardColumns = [
  'game',
  'uuid',
  'card_id',
  'name',
  'set_id',
  'set_name',
  'number',
  'tcgplayer_id',
  'image_url',
  'mtgjson_id',
  'scryfall_id',
  'rarity',
  'details',
  'variants',
  'market_price',
  'foil_price',
]

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function asText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function asId(value) {
  const id = typeof value === 'number' ? value : Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const price = Number(value)
  return Number.isFinite(price) && price >= 0 ? price.toFixed(2) : null
}

function getImageUrl(images) {
  if (!Array.isArray(images)) return null
  for (const image of images) {
    for (const size of ['large', 'medium', 'small']) {
      const candidate = asText(image?.[size])
      if (!candidate) continue
      try {
        if (new URL(candidate).protocol === 'https:') return candidate
      } catch {
        continue
      }
    }
  }
  return null
}

function getFoilPrice(printings) {
  if (!Array.isArray(printings)) return null
  const foilPrinting = printings.find((printing) => (
    typeof printing?.subTypeName === 'string'
      && /foil|holo/i.test(printing.subTypeName)
      && normalizePrice(printing.prices?.market) !== null
  ))
  return foilPrinting ? normalizePrice(foilPrinting.prices.market) : null
}

function getUpdatedSince(value) {
  if (value === null || value === undefined) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    throw new Error('The last API TCG sync timestamp is invalid.')
  }
  return date.toISOString()
}

export class ApiTcgPokemonCatalog extends AbstractCardCatalog {
  constructor({
    pool,
    apiKey = process.env.APITCG_API_KEY?.trim() || '',
    fetchImplementation = fetch,
    waitImplementation = wait,
  }) {
    super({
      pool,
      tableName: 'public.pokemon_cards',
      syncTableName: 'public.pokemon_catalog_sync',
      syncName,
      lockKey: catalogLock,
      columns: cardColumns,
      conflictColumns: ['game', 'uuid'],
    })
    this.apiKey = apiKey
    this.fetch = fetchImplementation
    this.wait = waitImplementation
  }

  get isConfigured() {
    return Boolean(this.apiKey)
  }

  async sync({ pagesPerRun = pageBudget } = {}) {
    if (!this.isConfigured) {
      throw new Error('Configura APITCG_API_KEY en las variables de entorno del backend.')
    }
    if (!Number.isSafeInteger(pagesPerRun) || pagesPerRun < 1 || pagesPerRun > pageBudget) {
      throw new TypeError(`The API TCG page budget must be between 1 and ${pageBudget}.`)
    }

    const client = await this.pool.connect()
    let lockAcquired = false
    try {
      const lockResult = await client.query(
        'SELECT pg_try_advisory_lock($1::bigint) AS locked',
        [catalogLock],
      )
      lockAcquired = lockResult.rows[0]?.locked === true
      if (!lockAcquired) {
        return { status: 'already-running', cards: 0, pages: 0 }
      }

      await client.query(
        `
          INSERT INTO public.pokemon_catalog_sync (
            name, last_synced_at, last_attempt_at, card_count, page_count, sync_mode
          )
          VALUES ($1, NULL, CURRENT_TIMESTAMP, 0, 0, 'initial')
          ON CONFLICT (name)
          DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at
        `,
        [syncName],
      )
      const stateResult = await client.query(
        `
          SELECT
            last_synced_at,
            sync_mode,
            next_offset,
            sync_updated_since,
            sync_cycle_started_at
          FROM public.pokemon_catalog_sync
          WHERE name = $1
          FOR UPDATE
        `,
        [syncName],
      )
      const state = stateResult.rows[0]
      const mode = state.sync_mode === 'incremental' || state.last_synced_at
        ? 'incremental'
        : 'initial'
      let cursor = Number(state.next_offset) || 0
      let updatedSince = getUpdatedSince(state.sync_updated_since)
      let cycleStartedAt = state.sync_cycle_started_at

      if (mode === 'incremental' && updatedSince === null) {
        updatedSince = getUpdatedSince(state.last_synced_at)
        const cycleResult = await client.query(
          `
            UPDATE public.pokemon_catalog_sync
            SET sync_mode = 'incremental',
                next_offset = 0,
                sync_total = NULL,
                sync_updated_since = $1,
                sync_cycle_started_at = CURRENT_TIMESTAMP
            WHERE name = $2
            RETURNING sync_cycle_started_at
          `,
          [updatedSince, syncName],
        )
        cursor = 0
        cycleStartedAt = cycleResult.rows[0]?.sync_cycle_started_at
      }

      let cardsProcessed = 0
      let pagesProcessed = 0
      while (pagesProcessed < pagesPerRun) {
        const result = await this.fetchPage(
          cursor,
          mode === 'incremental' ? updatedSince : null,
        )
        if (!Array.isArray(result.cards) || result.cards.length > pageSize) {
          throw new Error('API TCG returned an invalid paginated card response.')
        }

        let previousId = cursor
        for (const card of result.cards) {
          const id = asId(card?._id)
          if (!id || id <= previousId) {
            throw new Error('API TCG returned cards outside the requested cursor order.')
          }
          previousId = id
        }

        const completed = result.cards.length === 0
        const nextCursor = completed ? cursor : previousId
        const nextCardsProcessed = cardsProcessed + result.cards.length
        await client.query('BEGIN')
        try {
          await this.upsertCards(client, result.cards)
          await client.query(
            completed
              ? `
                UPDATE public.pokemon_catalog_sync
                SET last_synced_at = CASE
                      WHEN $1 = 'initial' THEN CURRENT_TIMESTAMP
                      ELSE COALESCE(sync_cycle_started_at, CURRENT_TIMESTAMP)
                    END,
                    sync_mode = 'incremental',
                    next_offset = 0,
                    sync_total = NULL,
                    sync_updated_since = NULL,
                    sync_updated_after = NULL,
                    sync_cycle_started_at = NULL,
                    card_count = $2,
                    page_count = page_count + 1
                WHERE name = $3
              `
              : `
                UPDATE public.pokemon_catalog_sync
                SET sync_mode = $1,
                    next_offset = $2,
                    sync_total = NULL,
                    sync_updated_since = $3,
                    sync_cycle_started_at = $4,
                    card_count = $5,
                    page_count = page_count + 1
                WHERE name = $6
              `,
            completed
              ? [mode, nextCardsProcessed, syncName]
              : [mode, nextCursor, updatedSince, cycleStartedAt, nextCardsProcessed, syncName],
          )
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }

        cardsProcessed = nextCardsProcessed
        pagesProcessed += 1
        cursor = nextCursor
        if (completed) {
          return {
            status: 'updated',
            cards: cardsProcessed,
            pages: pagesProcessed,
            totalCount: null,
            nextCursor: 0,
            mode,
          }
        }
      }

      return {
        status: 'partial',
        cards: cardsProcessed,
        pages: pagesProcessed,
        totalCount: null,
        nextCursor: cursor,
        mode,
      }
    } finally {
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [catalogLock])
        } catch (error) {
          console.error('API TCG catalog advisory lock release failed:', error.message)
        }
      }
      client.release()
    }
  }

  async syncIfDue({ now = Date.now(), intervalMs = syncIntervalMs } = {}) {
    if (!this.isConfigured) {
      throw new Error('Configura APITCG_API_KEY en las variables de entorno del backend.')
    }

    const client = await this.pool.connect()
    let lockAcquired = false
    try {
      const lockResult = await client.query(
        'SELECT pg_try_advisory_lock($1::bigint) AS locked',
        [scheduleLock],
      )
      lockAcquired = lockResult.rows[0]?.locked === true
      if (!lockAcquired) {
        return { status: 'already-running', cards: 0, pages: 0 }
      }

      const syncResult = await client.query(
        `
          SELECT last_synced_at, last_attempt_at
          FROM public.pokemon_catalog_sync
          WHERE name = $1
        `,
        [syncName],
      )
      const sync = syncResult.rows[0]
      const lastActivity = Math.max(
        sync?.last_synced_at ? new Date(sync.last_synced_at).getTime() : 0,
        sync?.last_attempt_at ? new Date(sync.last_attempt_at).getTime() : 0,
      )
      if (lastActivity > 0 && now - lastActivity < intervalMs) {
        return { status: 'not-due', cards: 0, pages: 0 }
      }

      return await this.sync()
    } finally {
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [scheduleLock])
        } catch (error) {
          console.error('API TCG schedule advisory lock release failed:', error.message)
        }
      }
      client.release()
    }
  }

  async fetchPage(afterId = 0, updatedSince = null) {
    if (!this.isConfigured) {
      throw new Error('Configura APITCG_API_KEY en las variables de entorno del backend.')
    }
    if (!Number.isSafeInteger(afterId) || afterId < 0) {
      throw new TypeError('The API TCG cursor must be a non-negative integer.')
    }
    if (afterId > 0) await this.wait(pageDelayMs)

    const url = new URL(productsApiUrl)
    url.searchParams.set('tcg', 'pokemon')
    url.searchParams.set('type', 'card')
    url.searchParams.set('sortBy', '_id')
    url.searchParams.set('sortOrder', 'asc')
    url.searchParams.set('limit', String(pageSize))
    url.searchParams.set('afterId', String(afterId))
    if (updatedSince !== null) {
      url.searchParams.set('updatedSince', updatedSince)
    }

    for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
      let response
      try {
        response = await this.fetch(url, {
          headers: {
            Accept: 'application/json',
            'x-api-key': this.apiKey,
          },
          signal: AbortSignal.timeout(20000),
        })
      } catch (error) {
        if (attempt === retryLimit) {
          throw new Error(`API TCG request failed: ${error.message}`)
        }
        await this.wait(1000 * (2 ** attempt))
        continue
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt === retryLimit) {
          throw new Error(`API TCG returned HTTP ${response.status} after ${retryLimit + 1} attempts.`)
        }
        const retryAfter = Number(response.headers.get('retry-after'))
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 60_000)
          : 1000 * (2 ** attempt)
        await this.wait(waitMs)
        continue
      }

      if (!response.ok) {
        const body = (await response.text()).slice(0, 500)
        throw new Error(`API TCG request failed: HTTP ${response.status} - ${body}`)
      }

      let data
      try {
        data = await response.json()
      } catch {
        throw new Error('API TCG returned invalid JSON.')
      }
      if (data?.success !== true || !Array.isArray(data.data) || data.total !== null) {
        throw new Error('API TCG returned an invalid cursor response.')
      }

      return { cards: data.data }
    }

    throw new Error('API TCG request retries exhausted.')
  }

  mapCard(card) {
    const id = asId(card?._id)
    const name = asText(card?.name)
    if (id === null || !name || asText(card?.tcg?._id) !== 'pokemon') {
      throw new Error('API TCG returned a Pokémon card without a valid ID, game, or name.')
    }

    const attributes = card.attributes && typeof card.attributes === 'object'
      ? card.attributes
      : {}
    const markets = card.markets && typeof card.markets === 'object'
      ? card.markets
      : {}
    const tcgplayer = markets.tcgplayer && typeof markets.tcgplayer === 'object'
      ? markets.tcgplayer
      : {}
    const printings = Array.isArray(tcgplayer.printings) ? tcgplayer.printings : []
    const details = JSON.stringify({
      attributes,
      alias: card.alias && typeof card.alias === 'object' ? card.alias : {},
    })

    return [
      'pokemon',
      `apitcg-${id}`,
      String(id),
      name,
      asText(card.set?._id),
      asText(card.set?.name),
      asText(attributes.Number) || asText(card.code),
      tcgplayer.id === undefined || tcgplayer.id === null ? null : String(tcgplayer.id),
      getImageUrl(card.images),
      null,
      null,
      asText(attributes.Rarity),
      details,
      JSON.stringify(printings),
      normalizePrice(tcgplayer.prices?.market),
      getFoilPrice(printings),
    ]
  }

  async upsertCards(client, cards) {
    await super.upsertCards(client, cards)
    if (cards.length === 0) return

    const uuids = cards.map((card) => `apitcg-${card._id}`)
    await client.query(
      `
        UPDATE public.pokemon_inventory AS inventory
        SET card_id = catalog.card_id,
            name = catalog.name,
            set_id = catalog.set_id,
            set_name = catalog.set_name,
            number = catalog.number,
            tcgplayer_id = catalog.tcgplayer_id,
            image_url = catalog.image_url,
            mtgjson_id = catalog.mtgjson_id,
            scryfall_id = catalog.scryfall_id,
            rarity = catalog.rarity,
            details = catalog.details,
            variants = catalog.variants,
            foil_price = catalog.foil_price,
            updated_at = CURRENT_TIMESTAMP
        FROM public.pokemon_cards AS catalog
        WHERE inventory.game = catalog.game
          AND inventory.uuid = catalog.uuid
          AND catalog.uuid = ANY($1::varchar[])
      `,
      [uuids],
    )

    const tcgplayerIds = [...new Set(cards
      .map((card) => card.markets?.tcgplayer?.id)
      .filter((id) => id !== null && id !== undefined)
      .map(String))]
    if (tcgplayerIds.length === 0) return

    await client.query(
      `
        WITH catalog_matches AS (
          SELECT tcgplayer_id
          FROM public.pokemon_cards
          WHERE game = 'pokemon'
            AND tcgplayer_id = ANY($1::varchar[])
          GROUP BY tcgplayer_id
          HAVING COUNT(*) = 1
        ),
        inventory_matches AS (
          SELECT tcgplayer_id
          FROM public.pokemon_inventory
          WHERE LOWER(game) = 'pokemon'
            AND tcgplayer_id = ANY($1::varchar[])
          GROUP BY tcgplayer_id
          HAVING COUNT(*) = 1
        )
        UPDATE public.pokemon_inventory AS inventory
        SET game = catalog.game,
            uuid = catalog.uuid,
            card_id = catalog.card_id,
            name = catalog.name,
            set_id = catalog.set_id,
            set_name = catalog.set_name,
            number = catalog.number,
            image_url = catalog.image_url,
            mtgjson_id = catalog.mtgjson_id,
            scryfall_id = catalog.scryfall_id,
            rarity = catalog.rarity,
            details = catalog.details,
            variants = catalog.variants,
            foil_price = catalog.foil_price,
            updated_at = CURRENT_TIMESTAMP
        FROM catalog_matches AS matched
        JOIN inventory_matches USING (tcgplayer_id)
        JOIN public.pokemon_cards AS catalog
          ON catalog.game = 'pokemon'
          AND catalog.tcgplayer_id = matched.tcgplayer_id
        WHERE LOWER(inventory.game) = 'pokemon'
          AND inventory.tcgplayer_id = matched.tcgplayer_id
          AND inventory.uuid IS DISTINCT FROM catalog.uuid
      `,
      [tcgplayerIds],
    )
  }
}

export function syncPokemonCatalog(pool, options = {}) {
  return new ApiTcgPokemonCatalog({ pool, ...options }).sync()
}
