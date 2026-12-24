import { AbstractCardCatalog } from './abstract-card-catalog.js'

const pokemonApiUrl = 'https://api.justtcg.com/v1/cards'
const catalogLock = '752191024853'
const scheduleLock = '752191024854'
const syncIntervalMs = 24 * 60 * 60 * 1000
const pageSize = 100
const pageDelayMs = 1250
const retryLimit = 4
const cardColumns = [
  'game',
  'uuid',
  'card_id',
  'name',
  'set_id',
  'set_name',
  'number',
  'tcgplayer_id',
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
      syncName: 'justtcg-pokemon',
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
          WHERE name = 'justtcg-pokemon'
        `,
      )
      const sync = syncResult.rows[0]
      const lastActivity = Math.max(
        sync?.last_synced_at ? new Date(sync.last_synced_at).getTime() : 0,
        sync?.last_attempt_at ? new Date(sync.last_attempt_at).getTime() : 0,
      )
      if (lastActivity > 0 && now - lastActivity < intervalMs) {
        return { status: 'not-due', cards: 0, pages: 0 }
      }

      await client.query(
        `
          INSERT INTO public.pokemon_catalog_sync (
            name, last_synced_at, last_attempt_at, card_count, page_count
          )
          VALUES ('justtcg-pokemon', NULL, CURRENT_TIMESTAMP, 0, 0)
          ON CONFLICT (name)
          DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at
        `,
      )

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

  async fetchPage(page) {
    if (!this.isConfigured) {
      throw new Error('Configura JUSTTCG_API_KEY en las variables de entorno del backend.')
    }
    if (page > 1) await this.wait(pageDelayMs)

    const url = new URL(pokemonApiUrl)
    url.searchParams.set('game', 'pokemon')
    url.searchParams.set('limit', String(pageSize))
    url.searchParams.set('offset', String((page - 1) * pageSize))
    url.searchParams.set('include_null_prices', 'true')
    url.searchParams.set('include_price_history', 'false')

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
          throw new Error(`JustTCG request failed: ${error.message}`)
        }
        await this.wait(1000 * (2 ** attempt))
        continue
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt === retryLimit) {
          throw new Error(`JustTCG returned HTTP ${response.status} after ${retryLimit + 1} attempts.`)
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
        throw new Error(`JustTCG request failed: HTTP ${response.status} - ${body}`)
      }

      let data
      try {
        data = await response.json()
      } catch {
        throw new Error('JustTCG returned invalid JSON.')
      }
      if (
        !Array.isArray(data?.data) ||
        !Number.isSafeInteger(data.meta?.total) ||
        data.meta.total < 0
      ) {
        throw new Error('JustTCG returned an invalid paginated card response.')
      }

      return { cards: data.data, totalCount: data.meta.total }
    }

    throw new Error('JustTCG request retries exhausted.')
  }

  mapCard(card) {
    const uuid = asText(card?.uuid)
    const game = asText(card?.game)
    if (
      !uuid ||
      !game ||
      typeof card?.name !== 'string' ||
      !card.name.trim()
    ) {
      throw new Error('JustTCG returned a card without a stable UUID, game, or name.')
    }

    const variants = Array.isArray(card.variants) ? card.variants : []
    return [
      game,
      uuid,
      asText(card.id),
      card.name.trim(),
      asText(card.set),
      asText(card.set_name),
      asText(card.number),
      asText(card.tcgplayerId),
      asText(card.mtgjsonId),
      asText(card.scryfallId),
      asText(card.rarity),
      asText(card.details),
      JSON.stringify(variants),
      getMarketPrice(variants, false),
      getMarketPrice(variants, true),
    ]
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
  }
}

export function syncPokemonCatalog(pool, options = {}) {
  return new JustTcgPokemonCatalog({ pool, ...options }).sync()
}
