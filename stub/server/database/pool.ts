import pg from 'pg'
import { useLogger } from '../utils/logger'

const { Pool } = pg

const logger = useLogger('pg-pool')

/** How long a `connect()` waits for a place in the pool, or for a new connection. */
const CONNECT_TIMEOUT_MS = 15_000

/**
 * The places in every pool. pg-pool's own default is ten. Every process that
 * talks to the database — each app instance, the migrate job, the seed — takes
 * its pool from here, so the sum of their places is what the server must
 * accept. Past its limit Postgres refuses the connection (`53300`, "remaining
 * connection slots are reserved"); a caller past the fourth here waits in the
 * pool's queue, up to `CONNECT_TIMEOUT_MS`, and is not refused by the server.
 * Raise it with the server's limit in mind.
 */
const POOL_MAX_CONNECTIONS = 4

/**
 * The one place a `pg.Pool` is built: the web app, the migrate job and the
 * seed all take theirs from here.
 *
 * Every pool it returns carries an `error` listener. node-postgres emits
 * `error` on the pool when a connection dies while it sits idle: a restarted
 * or maintained Postgres terminates idle connections (`57P01`), and a network
 * drop looks the same. By the time the event fires the pool has already
 * discarded that client, and the next query opens a new connection, so there
 * is nothing to recover. But an `error` event with no listener is thrown
 * instead, and that is an `uncaughtException`: Nitro traps it in the web
 * process, and it ends a plain Node process such as the migrate job. The
 * listener logs and returns.
 *
 * The pool's listener hears idle clients only. A client that is checked out
 * when it dies (`pool.connect()`: every drizzle transaction, the migrate job's
 * one held client) emits `error` on the client itself, so every client gets a
 * listener of its own as well. That listener recovers nothing, and hides
 * nothing from the caller: the query in flight rejects and every later query
 * on the client rejects. A transaction fails to its caller, as before; the
 * process is what survives.
 *
 * The listener also takes the dead client out of the pool, there and then.
 * pg-pool counts a checked-out client until its caller releases it, and one
 * caller never does: drizzle-orm sends `begin` outside the `try` whose
 * `finally` holds the release (`node-postgres/session.js`, 0.45.1 through
 * 0.45.4), so a connection that dies between `pool.connect()` and the answer
 * to `begin` would keep one of the pool's places for the life of the process.
 * One for each place, and `pool.connect()` waits for ever. A client that has
 * emitted `error` answers nothing more, so its caller loses nothing when the
 * pool lets go early. The release that most callers still make afterwards
 * does nothing: pg-pool throws on a second release, and from drizzle's
 * `finally` that throw would replace the error the transaction failed with.
 *
 * What this does not reach is a `begin` that fails on a healthy connection.
 * That client emits no `error`, and drizzle still keeps it.
 *
 * So a pool can still fill and stay full, and pg-pool arms no clock on a
 * queued `connect()` unless it is told to: a caller on a full pool waits for
 * ever, and a leaked pool hangs every database request until the process
 * restarts, with no error to show for it. Every pool from here waits
 * `CONNECT_TIMEOUT_MS` at most. After it the caller fails with pg-pool's
 * "timeout exceeded when trying to connect", so an exhausted pool is errors in
 * the log rather than a silent hang; the process still recovers nothing by
 * itself. The same bound covers opening a new connection, the migrate job's
 * one `connect()` included: a server that never answers the startup message
 * is a failed job, not one that hangs.
 *
 * One death is one log line. The client's listener speaks only while the
 * client is checked out, and its own release ends that: with no query in
 * flight, a terminated backend's `57P01` and the closed socket behind it
 * would be two `error` events, and the release closes the client before the
 * second. Idle, the same event reaches the pool's listener through pg-pool,
 * and that one logs it.
 */
export function createPgPool(url: string): pg.Pool {
  const pool = new Pool({
    connectionString: url,
    max: POOL_MAX_CONNECTIONS,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  })

  pool.on('error', (err) => {
    logger.error('Postgres dropped an idle connection; the pool discarded it', err)
  })

  const checkedOut = new WeakSet<pg.PoolClient>()
  pool.on('acquire', client => checkedOut.add(client))
  pool.on('release', (_err, client) => checkedOut.delete(client))

  // Once per connection: pg-pool keeps a client for many check-outs.
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      if (!checkedOut.has(client))
        return
      // The caller's own release comes later, or never, and it reads
      // `client.release` when it does. (The `done` that `pool.connect(cb)`
      // hands out is the real one; nothing under `server/` uses that form.)
      const release = client.release
      client.release = () => {}
      release(err)

      logger.error('Postgres dropped a checked-out connection; its caller\'s queries reject, and the pool has discarded it', err)
    })
  })

  return pool
}
