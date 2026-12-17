import express from 'express'
import { pool } from './database.js'

const app = express()
const port = Number(process.env.PORT || 3001)

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port.')
}

app.disable('x-powered-by')

app.get('/api/health', async (_request, response) => {
  try {
    await pool.query('SELECT 1')
    response.json({ status: 'ok', database: 'connected' })
  } catch (error) {
    console.error('PostgreSQL health check failed:', error.message)
    response.status(503).json({ status: 'error', database: 'unavailable' })
  }
})

const server = app.listen(port, () => {
  console.log(`Backend listening on http://localhost:${port}`)
})

function shutdown() {
  server.close((error) => {
    if (error) {
      console.error('Backend shutdown failed:', error.message)
      process.exitCode = 1
    }

    pool.end().catch((poolError) => {
      console.error('PostgreSQL pool shutdown failed:', poolError.message)
      process.exitCode = 1
    })
  })
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
