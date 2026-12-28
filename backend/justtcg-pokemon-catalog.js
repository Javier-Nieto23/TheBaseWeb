import { AbstractCardCatalog } from './abstract-card-catalog.js'

const gamesApiUrl = 'https://api.justtcg.com/v1/games'
const cardsApiUrl = 'https://api.justtcg.com/v1/cards'
const catalogLock = '752191024853'
const scheduleLock = '752191024854'
const syncIntervalMs = 24 * 60 * 60 * 1000
const pageSize = 20
const pageBudget = 25
const pageDelayMs = 6500
const retryLimit = 4
const syncName = 'justtcg-pokemon-v2'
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

function getTcgplayerImageUrl(value) {
  const tcgplayerId = asText(value)
  return tcgplayerId && /^\d+$/.test(tcgplayerId)
    ? `https://tcgplayer-cdn.tcgplayer.com/product/${tcgplayerId}_200w.jpg`
    : null
}

function hasNoCardMetadata(card) {
  return !asText(card?.rarity)
    && (!asText(card?.number) || asText(card.number).toLowerCase() === 'n/a')
}

function isSealedProduct(card) {
  if (typeof card?.name !== 'string' || !hasNoCardMetadata(card)) return false

  const miscellaneousSet = normalizeGameName(card.set_name) === 'miscellaneous cards & products'
  const productName = /\b(collection|tin|booster|elite trainer|trainer box|bundle|blister|display|deck|box set|build\s*(?:&|and)\s*battle|promo box)\b/i
    .test(card.name)
  return miscellaneousSet || productName
}

function getSealedProductType(name) {
  if (/\b(?:elite trainer box|trainer box|etb)\b/i.test(name)) return 'Elite Trainer Box'
  if (/\bbooster\s*(?:box|display)\b/i.test(name)) return 'Booster Box'
  if (/\bbooster\b/i.test(name)) return 'Booster Pack'
  if (/\btin\b/i.test(name)) return 'Tin'
  if (/\b(?:collection|bundle)\b/i.test(name)) return 'Collection'
  if (/\b(?:deck|build\s*(?:&|and)\s*battle)\b/i.test(name)) return 'Deck'
  if (/\bblister\b/i.test(name)) return 'Blister'
  if (/\bdisplay\b/i.test(name)) return 'Display'
  if (/\bbox\b/i.test(name)) return 'Box'
  return 'Sealed product'
}

function normalizeGameName(value) {
  return typeof value === 'string'
    ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
    : ''
}

function normalizeGameId(value) {
  return normalizeGameName(value).replace(/[^a-z0-9]/g, '')
}

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const price = Number(value)
  return Number.isFinite(price) && price >= 0 ? price.toFixed(2) : null
}

function getNearMintVariant(variants, isFoil) {
  return variants.find((variant) => {
    if (typeof variant?.condition !== 'string' || variant.condition.toLowerCase() !== 'near mint') {
      return false
    }
    const foilPrinting = typeof variant.printing === 'string'
      && variant.printing.toLowerCase().includes('foil')
    return foilPrinting === isFoil
      && variant.priceStatus !== 'expired'
      && normalizePrice(variant.price) !== null
  })
}

function getMarketPrice(variants, isFoil) {
  const nearMintVariant = getNearMintVariant(variants, isFoil)
  return nearMintVariant ? normalizePrice(nearMintVariant.price) : null
}

function asUnixTimestamp(value) {
  if (value === null || value === undefined) return null
  const timestamp = Number(value)
  return Number.isSafeInteger(timestamp) && timestamp >= 0 ? timestamp : null
}

export class JustTcgPokemonCatalog extends AbstractCardCatalog {
  constructor({
    pool,
    apiKey = process.env.JUSTTCG_API_KEY?.trim() || '',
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
    this.pokemonGameId = null
  }

  get isConfigured() {
    return Boolean(this.apiKey)
  }

  async sync({ pagesPerRun = pageBudget } = {}) {
    if (!this.isConfigured) {
      throw new Error('Configura JUSTTCG_API_KEY en las variables de entorno del backend.')
    }
    if (!Number.isSafeInteger(pagesPerRun) || pagesPerRun < 1 || pagesPerRun > pageBudget) {
      throw new TypeError(`The JustTCG page budget must be between 1 and ${pageBudget}.`)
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

      await this.backfillImages(client)
      await client.query('BEGIN')
      try {
        await this.moveLegacySealedProducts(client)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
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
            sync_total,
            sync_updated_after,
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
      let offset = Number(state.next_offset) || 0
      let total = state.sync_total === null ? null : Number(state.sync_total)
      let updatedAfter = asUnixTimestamp(state.sync_updated_after)
      let cycleStartedAt = state.sync_cycle_started_at

      if (mode === 'incremental' && updatedAfter === null) {
        const lastSyncedAt = new Date(state.last_synced_at).getTime()
        if (!Number.isFinite(lastSyncedAt)) {
          throw new Error('The last JustTCG sync timestamp is invalid.')
        }
        updatedAfter = Math.max(0, Math.floor(lastSyncedAt / 1000) - 1)
        const cycleResult = await client.query(
          `
            UPDATE public.pokemon_catalog_sync
            SET sync_mode = 'incremental',
                next_offset = 0,
                sync_total = NULL,
                sync_updated_after = $1,
                sync_updated_since = NULL,
                sync_cycle_started_at = CURRENT_TIMESTAMP
            WHERE name = $2
            RETURNING sync_cycle_started_at
          `,
          [updatedAfter, syncName],
        )
        offset = 0
        total = null
        cycleStartedAt = cycleResult.rows[0]?.sync_cycle_started_at
      }

      let cardsProcessed = 0
      let pagesProcessed = 0
      while (pagesProcessed < pagesPerRun) {
        const result = await this.fetchPage(
          offset,
          mode === 'incremental' ? updatedAfter : null,
        )
        if (
          !Array.isArray(result.cards) ||
          !Number.isSafeInteger(result.totalCount) ||
          result.totalCount < 0 ||
          typeof result.hasMore !== 'boolean' ||
          result.cards.length > pageSize
        ) {
          throw new Error('JustTCG returned an invalid paginated card response.')
        }

        if (result.cards.length === 0 && result.hasMore) {
          throw new Error('JustTCG returned an empty page before the catalog ended.')
        }
        total = result.totalCount
        const nextOffset = offset + result.cards.length
        if (nextOffset > total) {
          throw new Error('JustTCG returned more cards than the catalog total.')
        }
        if (result.hasMore !== (nextOffset < total)) {
          throw new Error('JustTCG returned inconsistent pagination metadata.')
        }
        const completed = !result.hasMore || nextOffset >= total
        const nextCardsProcessed = cardsProcessed + result.cards.length
        await client.query('BEGIN')
        try {
          const sealedProducts = result.cards.filter(isSealedProduct)
          const cards = result.cards.filter((card) => !isSealedProduct(card))
          await this.upsertCards(client, cards)
          await this.upsertSealedProducts(client, sealedProducts)
          await this.deleteMovedSealedProducts(client, sealedProducts)
          if (completed && mode === 'initial' && total > 0) {
            await client.query(
              `
                DELETE FROM public.pokemon_cards AS stale
                WHERE LOWER(stale.game) = 'pokemon'
                  AND (
                    stale.uuid LIKE 'apitcg-%'
                    OR stale.game <> 'pokemon'
                  )
                  AND NOT EXISTS (
                    SELECT 1
                    FROM public.pokemon_inventory AS inventory
                    WHERE inventory.game = stale.game
                      AND inventory.uuid = stale.uuid
                  )
              `,
            )
          }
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
                    sync_updated_after = NULL,
                    sync_updated_since = NULL,
                    sync_cycle_started_at = NULL,
                    card_count = $2,
                    page_count = page_count + 1
                WHERE name = $3
              `
              : `
                UPDATE public.pokemon_catalog_sync
                SET sync_mode = $1,
                    next_offset = $2,
                    sync_total = $3,
                    sync_updated_after = $4,
                    sync_updated_since = NULL,
                    sync_cycle_started_at = $5,
                    card_count = $3,
                    page_count = page_count + 1
                WHERE name = $6
              `,
            completed
              ? [mode, total, syncName]
              : [mode, nextOffset, total, updatedAfter, cycleStartedAt, syncName],
          )
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }

        cardsProcessed = nextCardsProcessed
        pagesProcessed += 1
        offset = nextOffset
        if (completed) {
          return {
            status: 'updated',
            cards: cardsProcessed,
            pages: pagesProcessed,
            totalCount: total,
            nextOffset: 0,
            mode,
          }
        }
      }

      return {
        status: 'partial',
        cards: cardsProcessed,
        pages: pagesProcessed,
        totalCount: total,
        nextOffset: offset,
        mode,
      }
    } finally {
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [catalogLock])
        } catch (error) {
          console.error('JustTCG catalog advisory lock release failed:', error.message)
        }
      }
      client.release()
    }
  }

  async syncIfDue({ now = Date.now(), intervalMs = syncIntervalMs } = {}) {
    if (!this.isConfigured) {
      throw new Error('Configura JUSTTCG_API_KEY en las variables de entorno del backend.')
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
          console.error('JustTCG schedule advisory lock release failed:', error.message)
        }
      }
      client.release()
    }
  }

  async getPokemonGameId() {
    if (this.pokemonGameId) return this.pokemonGameId
    if (!this.isConfigured) {
      throw new Error('Configura JUSTTCG_API_KEY en las variables de entorno del backend.')
    }

    const url = new URL(gamesApiUrl)
    const response = await this.requestJson(url, 'games')
    if (!Array.isArray(response?.data)) {
      throw new Error('JustTCG returned an invalid games response.')
    }

    const exactId = response.data.filter((game) => normalizeGameId(game?.id) === 'pokemon')
    const exactName = response.data.filter((game) => normalizeGameId(game?.name) === 'pokemon')
    const possibleGames = response.data.filter((game) => (
      normalizeGameId(game?.id).startsWith('pokemon')
        || normalizeGameId(game?.name).startsWith('pokemon')
    ))
    const selectedGame = exactId.length === 1
      ? exactId[0]
      : exactId.length > 1
        ? null
        : exactName.length === 1
          ? exactName[0]
          : exactName.length > 1
            ? null
            : possibleGames.length === 1
              ? possibleGames[0]
              : null
    if (!selectedGame || !asText(selectedGame.id)) {
      const matches = (possibleGames.length ? possibleGames : response.data)
        .slice(0, 10)
        .map((game) => `${asText(game?.id) || '(sin id)'} (${asText(game?.name) || 'sin nombre'})`)
        .join(', ')
      throw new Error(
        `JustTCG /v1/games did not identify one Pokémon game. Matches: ${matches || 'none'}.`,
      )
    }

    this.pokemonGameId = selectedGame.id.trim()
    return this.pokemonGameId
  }

  async fetchPage(offset, updatedAfter = null) {
    if (!this.isConfigured) {
      throw new Error('Configura JUSTTCG_API_KEY en las variables de entorno del backend.')
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new TypeError('The JustTCG offset must be a non-negative integer.')
    }
    if (offset > 0) await this.wait(pageDelayMs)

    const gameId = await this.getPokemonGameId()
    const url = new URL(cardsApiUrl)
    url.searchParams.set('game', gameId)
    url.searchParams.set('limit', String(pageSize))
    url.searchParams.set('offset', String(offset))
    url.searchParams.set('include_null_prices', 'true')
    url.searchParams.set('include_price_history', 'false')
    if (updatedAfter !== null) {
      url.searchParams.set('updated_after', String(updatedAfter))
    }

    const response = await this.requestJson(url, 'cards')
    if (
      !Array.isArray(response?.data) ||
      !Number.isSafeInteger(response.meta?.total) ||
      response.meta.total < 0 ||
      !Number.isSafeInteger(response.meta?.offset) ||
      response.meta.offset !== offset ||
      typeof response.meta?.hasMore !== 'boolean'
    ) {
      throw new Error('JustTCG returned an invalid paginated card response.')
    }

    return {
      cards: response.data,
      totalCount: response.meta.total,
      hasMore: response.meta.hasMore,
    }
  }

  async requestJson(url, endpoint) {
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
          throw new Error(`JustTCG ${endpoint} request failed: ${error.message}`)
        }
        await this.wait(1000 * (2 ** attempt))
        continue
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt === retryLimit) {
          const body = (await response.text()).slice(0, 500)
          throw new Error(
            `JustTCG ${endpoint} returned HTTP ${response.status} after ${retryLimit + 1} attempts. ${body}`,
          )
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
        throw new Error(`JustTCG ${endpoint} request failed: HTTP ${response.status} - ${body}`)
      }

      try {
        return await response.json()
      } catch {
        throw new Error(`JustTCG ${endpoint} returned invalid JSON.`)
      }
    }

    throw new Error(`JustTCG ${endpoint} request retries exhausted.`)
  }

  mapCard(card) {
    const uuid = asText(card?.uuid)
    const gameName = normalizeGameName(card?.game)
    if (
      !uuid ||
      !gameName.startsWith('pokemon') ||
      typeof card?.name !== 'string' ||
      !card.name.trim()
    ) {
      throw new Error('JustTCG returned a card without a stable UUID, Pokémon game, or name.')
    }

    const variants = Array.isArray(card.variants) ? card.variants : []
    return [
      'pokemon',
      uuid,
      asText(card.id),
      card.name.trim(),
      asText(card.set),
      asText(card.set_name),
      asText(card.number),
      asText(card.tcgplayerId),
      getTcgplayerImageUrl(card.tcgplayerId),
      asText(card.mtgjsonId),
      asText(card.scryfallId),
      asText(card.rarity),
      asText(card.details),
      JSON.stringify(variants),
      getMarketPrice(variants, false),
      getMarketPrice(variants, true),
    ]
  }

  async upsertSealedProducts(client, products) {
    for (const product of products) {
      const name = asText(product?.name)
      const gameName = normalizeGameName(product?.game)
      if (!name || !gameName.startsWith('pokemon')) {
        throw new Error('JustTCG returned a sealed product without a Pokémon game or name.')
      }

      const tcgplayerId = asText(product.tcgplayerId)
      const externalProductId = tcgplayerId && /^\d+$/.test(tcgplayerId)
        ? tcgplayerId
        : null
      const variants = Array.isArray(product.variants) ? product.variants : []
      const values = [
        'pokemon',
        'Pokémon',
        externalProductId,
        asText(product.set_name),
        name,
        asText(product.set_name),
        getSealedProductType(name),
        asText(product.details),
        asText(product.image_url) || getTcgplayerImageUrl(tcgplayerId),
        getMarketPrice(variants, false),
      ]
      const insert = `
        INSERT INTO public.tcg_sealed_catalog (
          tcg, tcg_name, external_product_id, group_name, name, set_name,
          product_type, description, image_url, market_price_usd,
          source_active, last_seen_at, updated_at
        )
      `
      const assignments = `
        tcg_name = EXCLUDED.tcg_name,
        group_name = EXCLUDED.group_name,
        name = EXCLUDED.name,
        set_name = EXCLUDED.set_name,
        product_type = EXCLUDED.product_type,
        description = EXCLUDED.description,
        image_url = EXCLUDED.image_url,
        market_price_usd = EXCLUDED.market_price_usd,
        source_active = TRUE,
        last_seen_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      `

      if (externalProductId) {
        await client.query(
          `${insert}
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (tcg, external_product_id)
             WHERE external_product_id IS NOT NULL
           DO UPDATE SET ${assignments}`,
          values,
        )
      } else {
        await client.query(
          `${insert}
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
           WHERE NOT EXISTS (
             SELECT 1
             FROM public.tcg_sealed_catalog
             WHERE tcg = $1 AND external_product_id IS NULL AND name = $5
           )`,
          values,
        )
      }
    }
  }

  async deleteMovedSealedProducts(client, products) {
    const uuids = products.map((product) => asText(product?.uuid)).filter(Boolean)
    if (uuids.length === 0) return

    await client.query(
      `
        DELETE FROM public.pokemon_cards AS catalog
        WHERE catalog.game = 'pokemon'
          AND catalog.uuid = ANY($1::varchar[])
          AND NOT EXISTS (
            SELECT 1
            FROM public.pokemon_inventory AS inventory
            WHERE inventory.game = catalog.game
              AND inventory.uuid = catalog.uuid
          )
      `,
      [uuids],
    )
  }

  async moveLegacySealedProducts(client) {
    const result = await client.query(
      `
        SELECT
          uuid,
          name,
          game,
          set_name,
          number,
          tcgplayer_id AS "tcgplayerId",
          image_url,
          rarity,
          details,
          market_price,
          variants
        FROM public.pokemon_cards
        WHERE game = 'pokemon'
          AND (
            (
              LOWER(COALESCE(set_name, '')) = 'miscellaneous cards & products'
              AND rarity IS NULL
              AND (number IS NULL OR LOWER(number) = 'n/a')
            )
            OR name ~* '\\m(collection|tin|booster|elite trainer|trainer box|bundle|blister|display|deck|box set|build[[:space:]]*(&|and)[[:space:]]*battle|promo box)\\M'
          )
      `,
    )
    const products = result.rows.filter(isSealedProduct)
    if (products.length === 0) return

    await this.upsertSealedProducts(client, products)
    await this.deleteMovedSealedProducts(client, products)
  }

  async backfillImages(client) {
    await client.query(
      `
        UPDATE public.pokemon_cards
        SET image_url = 'https://tcgplayer-cdn.tcgplayer.com/product/'
          || tcgplayer_id || '_200w.jpg'
        WHERE game = 'pokemon'
          AND image_url IS NULL
          AND tcgplayer_id ~ '^[0-9]+$'
      `,
    )
    await client.query(
      `
        UPDATE public.pokemon_inventory AS inventory
        SET image_url = catalog.image_url
        FROM public.pokemon_cards AS catalog
        WHERE inventory.game = 'pokemon'
          AND catalog.game = inventory.game
          AND catalog.uuid = inventory.uuid
          AND catalog.image_url IS NOT NULL
          AND inventory.image_url IS DISTINCT FROM catalog.image_url
      `,
    )
    await client.query(
      `
        UPDATE public.pokemon_inventory AS inventory
        SET market_price = catalog.market_price,
            foil_price = catalog.foil_price,
            updated_at = CURRENT_TIMESTAMP
        FROM public.pokemon_cards AS catalog
        WHERE inventory.game = catalog.game
          AND inventory.uuid = catalog.uuid
          AND (
            inventory.market_price IS DISTINCT FROM catalog.market_price
            OR inventory.foil_price IS DISTINCT FROM catalog.foil_price
          )
      `,
    )
  }

  async upsertCards(client, cards) {
    await super.upsertCards(client, cards)
    if (cards.length === 0) return

    const uuids = cards.map((card) => card.uuid)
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
            market_price = catalog.market_price,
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
      .map((card) => card.tcgplayerId)
      .filter((id) => id !== null && id !== undefined && String(id).trim())
      .map(String))]
    if (tcgplayerIds.length === 0) return

    await client.query(
      `
        WITH catalog_matches AS (
          SELECT tcgplayer_id, MIN(uuid) AS uuid
          FROM public.pokemon_cards
          WHERE game = 'pokemon'
            AND uuid = ANY($2::varchar[])
            AND tcgplayer_id = ANY($1::varchar[])
          GROUP BY tcgplayer_id
          HAVING COUNT(*) = 1
        ),
        inventory_matches AS (
          SELECT tcgplayer_id, foil
          FROM public.pokemon_inventory
          WHERE LOWER(game) = 'pokemon'
            AND tcgplayer_id = ANY($1::varchar[])
          GROUP BY tcgplayer_id, foil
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
            market_price = catalog.market_price,
            foil_price = catalog.foil_price,
            updated_at = CURRENT_TIMESTAMP
        FROM catalog_matches AS matched
        JOIN inventory_matches USING (tcgplayer_id, foil)
        JOIN public.pokemon_cards AS catalog
          ON catalog.game = 'pokemon'
          AND catalog.uuid = matched.uuid
        WHERE LOWER(inventory.game) = 'pokemon'
          AND inventory.tcgplayer_id = matched.tcgplayer_id
          AND inventory.uuid IS DISTINCT FROM catalog.uuid
          AND NOT EXISTS (
            SELECT 1
            FROM public.pokemon_inventory AS collision
            WHERE collision.game = catalog.game
              AND collision.uuid = catalog.uuid
              AND collision.foil = inventory.foil
              AND collision.id <> inventory.id
          )
      `,
      [tcgplayerIds, uuids],
    )
  }
}

export function syncPokemonCatalog(pool, options = {}) {
  return new JustTcgPokemonCatalog({ pool, ...options }).sync()
}
