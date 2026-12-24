export class AbstractCardCatalog {
  constructor(options = {}) {
    if (new.target === AbstractCardCatalog) {
      throw new TypeError('AbstractCardCatalog cannot be instantiated directly.')
    }

    const {
      pool,
      tableName,
      syncTableName,
      syncName,
      lockKey,
      columns,
      conflictColumns = ['tcg', 'external_id'],
    } = options
    if (
      !/^public\.[a-z_]+$/.test(tableName) ||
      !/^public\.[a-z_]+$/.test(syncTableName) ||
      !/^\d+$/.test(lockKey) ||
      !Array.isArray(columns) ||
      columns.some((column) => !/^[a-z_]+$/.test(column)) ||
      !Array.isArray(conflictColumns) ||
      conflictColumns.length === 0 ||
      conflictColumns.some((column) => (
        !/^[a-z_]+$/.test(column) || !columns.includes(column)
      ))
    ) {
      throw new TypeError('Card catalog database identifiers must be fixed valid names.')
    }

    this.pool = pool
    this.tableName = tableName
    this.syncTableName = syncTableName
    this.syncName = syncName
    this.lockKey = lockKey
    this.columns = columns
    this.conflictColumns = conflictColumns
  }

  async fetchPage() {
    throw new Error('Card catalog adapters must implement fetchPage().')
  }

  mapCard() {
    throw new Error('Card catalog adapters must implement mapCard().')
  }

  async upsertCards(client, cards) {
    if (cards.length === 0) return

    const values = []
    const rows = cards.map((card) => {
      const cardValues = this.mapCard(card)
      if (!Array.isArray(cardValues) || cardValues.length !== this.columns.length) {
        throw new Error('Card catalog adapter returned an invalid card record.')
      }
      const placeholders = cardValues.map((value) => {
        values.push(value)
        return `$${values.length}`
      })
      return `(${placeholders.join(', ')}, CURRENT_TIMESTAMP)`
    })

    const assignments = this.columns
      .filter((column) => !this.conflictColumns.includes(column))
      .map((column) => `${column} = EXCLUDED.${column}`)
    assignments.push('updated_at = CURRENT_TIMESTAMP')

    await client.query(
      `
        INSERT INTO ${this.tableName} (${this.columns.join(', ')}, updated_at)
        VALUES ${rows.join(', ')}
        ON CONFLICT (${this.conflictColumns.join(', ')})
        DO UPDATE SET ${assignments.join(', ')}
      `,
      values,
    )
  }

  async sync() {
    const client = await this.pool.connect()
    let lockAcquired = false

    try {
      const lockResult = await client.query(
        'SELECT pg_try_advisory_lock($1::bigint) AS locked',
        [this.lockKey],
      )
      lockAcquired = lockResult.rows[0]?.locked === true
      if (!lockAcquired) {
        return { status: 'already-running', cards: 0, pages: 0 }
      }

      let page = 1
      let totalCount = null
      let cardsSynced = 0
      let pagesSynced = 0

      while (totalCount === null || cardsSynced < totalCount) {
        const result = await this.fetchPage(page)
        if (
          !Array.isArray(result.cards) ||
          !Number.isSafeInteger(result.totalCount) ||
          result.totalCount < 0
        ) {
          throw new Error('Card provider returned an invalid paginated response.')
        }
        if (totalCount !== null && result.totalCount !== totalCount) {
          throw new Error('Card provider changed the catalog size during synchronization.')
        }
        totalCount = result.totalCount
        if (result.cards.length === 0 && cardsSynced < totalCount) {
          throw new Error('Card provider returned an empty page before the catalog ended.')
        }
        if (cardsSynced + result.cards.length > totalCount) {
          throw new Error('Card provider returned more records than the catalog total.')
        }

        if (result.cards.length > 0) {
          await client.query('BEGIN')
          try {
            await this.upsertCards(client, result.cards)
            await client.query('COMMIT')
          } catch (error) {
            await client.query('ROLLBACK')
            throw error
          }
        }

        cardsSynced += result.cards.length
        pagesSynced += 1
        if (pagesSynced > 10000) {
          throw new Error('Card provider exceeded the maximum catalog page count.')
        }
        page += 1
      }

      await client.query(
        `
          INSERT INTO ${this.syncTableName} (name, last_synced_at, card_count, page_count)
          VALUES ($1, CURRENT_TIMESTAMP, $2, $3)
          ON CONFLICT (name)
          DO UPDATE SET
            last_synced_at = EXCLUDED.last_synced_at,
            card_count = EXCLUDED.card_count,
            page_count = EXCLUDED.page_count
        `,
        [this.syncName, cardsSynced, pagesSynced],
      )

      return { status: 'updated', cards: cardsSynced, pages: pagesSynced }
    } finally {
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [this.lockKey])
        } catch (error) {
          console.error('Card catalog advisory lock release failed:', error.message)
        }
      }
      client.release()
    }
  }
}
