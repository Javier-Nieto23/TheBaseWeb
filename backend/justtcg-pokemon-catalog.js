import { AbstractCardCatalog } from './abstract-card-catalog.js'

const pokemonApiUrl = 'https://api.justtcg.com/v1/cards'
const catalogLock = '752191024853'
const pageSize = 100
const pageDelayMs = 1250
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
  'card_data',
]

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function asText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function asJsonArray(value) {
  return JSON.stringify(Array.isArray(value) ? value : [])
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
    })
    this.apiKey = apiKey
    this.fetch = fetchImplementation
    this.wait = waitImplementation
  }

  get isConfigured() {
    return Boolean(this.apiKey)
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
    const externalId = asText(card?.uuid) || asText(card?.id)
    if (
      !externalId ||
      typeof card?.name !== 'string' ||
      !card.name.trim()
    ) {
      throw new Error('JustTCG returned a card without a stable ID or name.')
    }

    const variants = Array.isArray(card.variants) ? card.variants : []
    const setId = asText(card.set)
    return [
      'Pokemon',
      externalId,
      card.name.trim(),
      card.name.trim(),
      setId,
      setId,
      asText(card.set_name),
      asText(card.number),
      null,
      asText(card.rarity) || 'unknown',
      null,
      asText(card.details),
      null,
      null,
      null,
      asJsonArray(card.colors),
      asJsonArray(card.color_identity),
      asJsonArray(card.keywords),
      null,
      null,
      null,
      null,
      null,
      null,
      getMarketPrice(variants, false),
      getMarketPrice(variants, true),
      JSON.stringify(card),
    ]
  }
}

export function syncPokemonCatalog(pool, options = {}) {
  return new JustTcgPokemonCatalog({ pool, ...options }).sync()
}
