import { config } from 'dotenv'
import { Pool } from 'pg'
import { fileURLToPath } from 'node:url'

config({ path: fileURLToPath(new URL('./.env', import.meta.url)) })

const connectionString = process.env.DATABASE_URL

if (!connectionString) {
  throw new Error('DATABASE_URL is required. Set it in backend/.env.')
}

export const pool = new Pool({
  connectionString,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  max: 10,
})

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error:', error.message)
})
