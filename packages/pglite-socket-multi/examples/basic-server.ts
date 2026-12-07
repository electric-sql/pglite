import { WorkerPostmaster } from '@electric-sql/pglite/multiproc'
import { PGLiteSocketMultiServer } from '../src'

// The database lives in a directory on disk
const postmaster = await WorkerPostmaster.create('./pgdata-example')

const server = new PGLiteSocketMultiServer({
  postmaster,
  port: 5432,
  host: '127.0.0.1',
})
await server.start()
console.log(`Listening on ${server.getServerConn()}`)
console.log('Try: psql "postgresql://postgres@127.0.0.1:5432/postgres"')

process.on('SIGINT', async () => {
  await server.stop()
  await postmaster.close()
  process.exit(0)
})
