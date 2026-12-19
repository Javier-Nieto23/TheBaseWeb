const gamesApiUrl = 'https://api.justtcg.com/v1/games'
const gamesCacheDurationMs = 60 * 60 * 1000

export class JustTcgError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export class JustTcg {
  constructor({
    apiKey = process.env.JUSTTCG_API_KEY?.trim() || '',
    fetchImplementation = fetch,
    now = () => Date.now(),
  } = {}) {
    this.apiKey = apiKey
    this.fetch = fetchImplementation
    this.now = now
    this.gamesCache = null
    this.gamesCacheExpiresAt = 0
    this.gamesRequest = null
  }

  async getGames() {
    if (!this.apiKey) {
      throw new JustTcgError(503, 'JustTCG no está configurado. Añade JUSTTCG_API_KEY al backend.')
    }

    if (this.gamesCache && this.gamesCacheExpiresAt > this.now()) {
      return this.gamesCache
    }

    if (!this.gamesRequest) {
      this.gamesRequest = this.fetchGames()
        .then((games) => {
          this.gamesCache = games
          this.gamesCacheExpiresAt = this.now() + gamesCacheDurationMs
          return games
        })
        .finally(() => {
          this.gamesRequest = null
        })
    }

    return this.gamesRequest
  }

  async fetchGames() {
    let response
    try {
      response = await this.fetch(gamesApiUrl, {
        headers: { 'x-api-key': this.apiKey },
        signal: AbortSignal.timeout(10000),
      })
    } catch (error) {
      console.error('JustTCG games request failed:', error.message)
      throw new JustTcgError(502, 'No se pudo consultar la lista de juegos de JustTCG.')
    }

    if (!response.ok) {
      console.error('JustTCG games request returned status:', response.status)
      throw new JustTcgError(502, 'No se pudo consultar la lista de juegos de JustTCG.')
    }

    let data
    try {
      data = await response.json()
    } catch {
      throw new JustTcgError(502, 'JustTCG devolvió una respuesta inválida.')
    }

    if (
      !Array.isArray(data?.data) ||
      data.data.some((game) => (
        typeof game?.id !== 'string' ||
        typeof game?.name !== 'string'
      ))
    ) {
      throw new JustTcgError(502, 'JustTCG devolvió una lista de juegos inválida.')
    }

    return data.data.map((game) => ({
      id: game.id,
      name: game.name,
      sealedCount: Number.isSafeInteger(game.sealed_count) ? game.sealed_count : null,
    }))
  }
}
