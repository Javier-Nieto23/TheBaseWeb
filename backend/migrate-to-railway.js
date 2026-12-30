import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { parse } from 'dotenv'
import { fileURLToPath } from 'node:url'

const localEnvPath = fileURLToPath(new URL('./.env', import.meta.url))
const localEnv = parse(await readFile(localEnvPath))
const sourceUrl = localEnv.DATABASE_URL
const targetUrl = process.env.RAILWAY_DATABASE_URL?.trim()
const tables = [
  { name: 'magic_inventory', key: 'id', sequence: true },
  { name: 'pokemon_cards', key: 'id', sequence: true, optional: true },
  { name: 'pokemon_inventory', key: 'id', sequence: true, optional: true },
  { name: 'tcg_sealed_catalog', key: 'id', sequence: true, optional: true },
  { name: 'tcg_sealed_inventory', key: 'id', sequence: true, optional: true },
  { name: 'accessories_inventory', key: 'id', sequence: true, optional: true },
  { name: 'users', key: 'id', sequence: true },
  { name: 'payment_orders', key: 'id', sequence: false },
  { name: 'payment_order_items', key: 'id', sequence: true },
  { name: 'cash_register_sessions', key: 'id', sequence: false, optional: true },
  {
    name: 'pos_sales',
    key: 'ticket_number',
    sequence: true,
    sequenceColumn: 'ticket_number',
    optional: true,
  },
  { name: 'pos_sale_items', key: 'id', sequence: true, optional: true },
  { name: 'pos_sale_payments', key: 'id', sequence: true, optional: true },
  { name: 'cash_register_movements', key: 'id', sequence: true, optional: true },
]
const pageSize = 200

function getConnectionIdentity(connectionString) {
  const url = new URL(connectionString)
  return `${url.hostname}:${url.port || '5432'}${url.pathname}`
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`
}

async function getColumns(pool, tableName, optional = false) {
  const result = await pool.query(
    `
      SELECT column_name, is_nullable, column_default, is_identity, is_generated
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position
    `,
    [tableName],
  )

  if (result.rows.length === 0) {
    if (optional) return null
    throw new Error(`Required table public.${tableName} does not exist.`)
  }

  return result.rows
}

async function migrateTable(sourcePool, targetClient, { name, key, optional = false }) {
  const sourceColumnInfo = await getColumns(sourcePool, name, optional)
  if (!sourceColumnInfo) {
    console.log(`Skipped public.${name}; it does not exist in the local source.`)
    return 0
  }
  const targetColumnInfo = await getColumns(targetClient, name)
  const sourceColumns = sourceColumnInfo.map((column) => column.column_name)
  const sourceColumnNames = new Set(sourceColumns)
  const targetColumnNames = new Set(targetColumnInfo.map((column) => column.column_name))
  const sourceColumnsMissingFromTarget = sourceColumns.filter((column) => !targetColumnNames.has(column))
  const targetColumnsMissingFromSource = targetColumnInfo.filter((column) => (
    !sourceColumnNames.has(column.column_name)
    && column.is_nullable === 'NO'
    && column.column_default === null
    && column.is_identity !== 'YES'
    && column.is_generated === 'NEVER'
  ))

  if (sourceColumnsMissingFromTarget.length > 0 || targetColumnsMissingFromSource.length > 0) {
    throw new Error(`The local and Railway schemas differ for public.${name}.`)
  }

  const columnsSql = sourceColumns.map(quoteIdentifier).join(', ')
  const tableSql = `public.${quoteIdentifier(name)}`
  const keySql = quoteIdentifier(key)
  let lastKey = null
  let copiedCount = 0

  while (true) {
    const sourceRows = lastKey === null
      ? await sourcePool.query(
        `SELECT ${columnsSql} FROM ${tableSql} ORDER BY ${keySql} LIMIT $1`,
        [pageSize],
      )
      : await sourcePool.query(
        `SELECT ${columnsSql} FROM ${tableSql} WHERE ${keySql} > $1 ORDER BY ${keySql} LIMIT $2`,
        [lastKey, pageSize],
      )

    if (sourceRows.rows.length === 0) {
      break
    }

    const values = []
    const valueGroups = sourceRows.rows.map((row) => {
      const placeholders = sourceColumns.map((column) => {
        values.push(row[column])
        return `$${values.length}`
      })
      return `(${placeholders.join(', ')})`
    })

    await targetClient.query(
      `INSERT INTO ${tableSql} (${columnsSql}) VALUES ${valueGroups.join(', ')}`,
      values,
    )
    copiedCount += sourceRows.rows.length
    lastKey = sourceRows.rows[sourceRows.rows.length - 1][key]
  }

  return copiedCount
}

async function runMigration() {
  if (!sourceUrl) {
    throw new Error('DATABASE_URL is missing from backend/.env, the local migration source.')
  }
  if (!targetUrl) {
    throw new Error('Set RAILWAY_DATABASE_URL to the Railway public PostgreSQL URL for this run.')
  }
  if (getConnectionIdentity(sourceUrl) === getConnectionIdentity(targetUrl)) {
    throw new Error('The local source and Railway target must be different databases.')
  }

  const sourcePool = new Pool({
    connectionString: sourceUrl,
    connectionTimeoutMillis: 10000,
    max: 1,
  })
  const targetPool = new Pool({
    connectionString: targetUrl,
    connectionTimeoutMillis: 10000,
    max: 1,
  })

  try {
    const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
    await targetPool.query(schema)

    const targetClient = await targetPool.connect()
    try {
      await targetClient.query('BEGIN')
      await targetClient.query(
        `LOCK TABLE ${tables.map(({ name }) => `public.${quoteIdentifier(name)}`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`,
      )

      for (const { name } of tables) {
        const result = await targetClient.query(
          `SELECT COUNT(*)::int AS count FROM public.${quoteIdentifier(name)}`,
        )
        if (result.rows[0].count > 0) {
          throw new Error(`Railway table public.${name} is not empty; refusing to merge or overwrite data.`)
        }
      }

      for (const table of tables) {
        const count = await migrateTable(sourcePool, targetClient, table)
        console.log(`Migrated ${count} row(s) from public.${table.name}.`)
      }

      for (const { name, sequence, sequenceColumn = 'id' } of tables) {
        if (!sequence) continue
        await targetClient.query(
          `
            SELECT setval(
              pg_get_serial_sequence($1, $2),
              COALESCE(MAX(${quoteIdentifier(sequenceColumn)}), 1),
              COUNT(*) > 0
            )
            FROM public.${quoteIdentifier(name)}
          `,
          [`public.${name}`, sequenceColumn],
        )
      }

      await targetClient.query('COMMIT')
      console.log('Railway data migration completed. Local auth sessions were not copied.')
    } catch (error) {
      await targetClient.query('ROLLBACK')
      throw error
    } finally {
      targetClient.release()
    }
  } finally {
    await Promise.all([sourcePool.end(), targetPool.end()])
  }
}

runMigration().catch((error) => {
  console.error('Railway data migration failed:', error.message)
  process.exitCode = 1
})
