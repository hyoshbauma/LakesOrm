# Lakes ORM

LakesORM is a modern Object-Relational Mapper (ORM) built specifically for TypeScript (Bun) developers, designed to simplify PostgreSQL database interactions. It is in active development (see `version` in package.json), focusing on robust data modelling and type safety for complex applications.

**Contents**

- [Getting started](#getting-started): install, configure, the CLI, table models and migrations
- [Model queries](#model-queries): [models](#models), [update() and delete()](#update-and-delete-on-model-queries)
- [Builder queries](#builder-queries): [`build()` and `execute()`](#query-builders-build-and-execute), [`TransactionBuilder`](#transactionbuilder)
- [DB queries](#db-queries): [`DB.table()`](#queries-without-a-model-dbtable), [`DB.rawQuery()`](#raw-sql-dbrawquery), [`DB.transaction()`](#transactions-dbtransaction), [`DB.beginTransaction()`](#transactions-by-hand-dbbegintransaction)
- [Aliases](#aliases): [in model queries](#aliases-in-model-queries), [in builder queries](#aliases-in-builder-queries)
- [Tools](#tools): [encrypted columns](#encrypted-columns), [encrypted ids](#encrypted-ids), [UUIDv4 and UUIDv7](#generating-ids-uuidv4-and-uuidv7)

A PDF with examples for every part is in [docs/lakesorm-examples.pdf](docs/lakesorm-examples.pdf).

---

## Tech Stack

| Layers | Technology |
|---|---|
| Runtime | Bun (the ORM uses Bun's file APIs); npm 11 to publish the package |
| Database | PostgreSQL; 18 or higher for generated columns |
| Driver | `pg`, bundled in the package |

Models use decorators, so the consumer project's `tsconfig.json` needs:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```



# Getting started

Install the package, configure it, generate the table models and write migrations.

## Quick Start

You need a Local NPM registry; this documentation uses Verdaccio
Verdaccio can be installed in 2 ways :

| Type | Installation details |
|---|---|
| NPM | `Install globally via npm`|  
| Docker| `Run a Docker container` | 



1. Install dependencies
```bash
bun install
```
2. To build the npm package:
```bash
bun run build
```

Skip step 3 if you have a local or online NPM registry; then update step 7 correctly


3.1 Install globally via npm (Local NPM registry)
```bash
npm install -g verdaccio
```
3.2 Launch the local registry by running:
```bash
verdaccio
```

By default, the server will start running at http://localhost:4873


3.3 Point npm to your Local Registry

```bash
npm config set registry http://localhost:4873/
```
Alternatively, create a .npmrc file inside a specific project root and add registry=http://localhost:4873/ to isolate its use


3.4 To publish packages, create a user profile in your local instance:

```bash
npm adduser --registry http://localhost:4873/
```
4. Run npm publish inside the LakesORM directory.

```bash
npm publish
```


5. Create a new Bun project
```bash
bun create hono@latest my-app
```

6. cd into the project you have created
```bash
cd my-app
```

7. Install the npm dependency from Verdaccio
```bash
bun add  @blm/lakesorm
```

## Key Environment Variables

`DATABASE_URL` and `DB_DRIVER` must be set in the project's `.env`: LakesORM has no defaults for them. When one is missing, the first query that needs it throws a `ConfigurationError` that names it.

With a `src/database/lakes/database-config.ts` (`bun run lakes database --config`), the write database comes from its `writes` instead of `DATABASE_URL` (and it is required there), and its `driver`, `appKey`, `connectionLimit` and `connectionWaitTime` come before `DB_DRIVER`, `APP_KEY`, `CONNECTION_LIMIT` and `CONNECTION_WAIT_TIME`: see [Database configuration](#database-configuration-write-databases-and-read-replicas).

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | The Postgres connection string: `postgres://user:password@localhost:5432/my_database` |
| `DB_DRIVER` | The driver: `pgsql`, the only one supported |
| `CONNECTION_LIMIT` | Optional. How many connections the pool keeps open and reuses at most; `10` when it is not set |
| `CONNECTION_WAIT_TIME` | Optional, PostgreSQL only. How long a query waits for a connection before it fails, in seconds (`30`, `2.5`), or `infinite`; `infinite` (no limit) when it is not set. With `mysql` the wait is always 10 seconds |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` | Only with the `src/database/lakes/database-config.ts` that `bun run lakes database --config` writes: the write database, which then replaces `DATABASE_URL`. Required there (`DB_PORT` is 5432 when empty, `DB_PASSWORD` can be empty): without them every query fails with a `ConfigurationError`. See [Database configuration](#database-configuration-write-databases-and-read-replicas) |
| `DB_READ_HOST`, `DB_READ_PORT`, `DB_READ_USERNAME`, `DB_READ_PASSWORD`, `DB_READ_DATABASE` | Optional, with that `database-config.ts`: the read replica. While they are empty, every query goes to the write database |
| `DATABASE_READ_URL` | Optional, with a `database-config.ts` written by `--config --url`: the read replica's URL (the write database is `DATABASE_URL`). While it is empty, every query goes to `DATABASE_URL` |
| `APP_KEY` | Optional: only a project with encrypted columns or ids needs it. Key for encrypted columns and ids: 32 random bytes, base64-encoded. `bun run lakes key -g` makes one and writes it in `.env`. There is no built-in key: without `APP_KEY`, writing or reading an encrypted column or id throws a `ConfigurationError`. Keep it secret, and keep the same key: values encrypted with one key can't be read with another |

```bash
# .env
DATABASE_URL="postgres://postgres:secret@127.0.0.1:5432/my_app"
DB_DRIVER=pgsql
APP_KEY="<written by: bun run lakes key -g>"   # optional
CONNECTION_LIMIT=10   # optional, 10 by default
CONNECTION_WAIT_TIME=30   # optional: seconds, or infinite (the default)
# with src/database/lakes/database-config.ts (bun run lakes database --config):
# the write database (required there), then the read replica (optional)
DB_HOST=127.0.0.1
DB_PORT=5432
DB_USERNAME=postgres
DB_PASSWORD=secret
DB_DATABASE=my_app
DB_READ_HOST=replica-host
DB_READ_PORT=5432
DB_READ_USERNAME=postgres
DB_READ_PASSWORD=secret
DB_READ_DATABASE=my_app
```

Full variable reference: [.env.example](.env.example)

Bun loads `.env` by itself.


## Database connection

Connections are managed by `LakesPool`, one per `DATABASE_URL`, which wraps the pool of `pg`:

| What | How |
|---|---|
| Pool size | Up to `CONNECTION_LIMIT` connections open at once (10 when it is not set); a query made while they are all busy waits for one to be free |
| Wait time | How long a query waits for a connection (one to be free, or the server to accept a new one) before it fails with a `ConnectionError`: `CONNECTION_WAIT_TIME` for PostgreSQL, in seconds; no limit (`infinite`) by default. 10 seconds for MySQL |
| Reuse | A query borrows an open connection and gives it back as soon as it is done |
| Staying open | Idle connections are never closed for being idle, and use TCP keep-alive; they don't keep a script running once its work is done |
| Giving back | A transaction's connection goes back open when it commits or rolls back; one whose ROLLBACK or COMMIT failed is closed, since it may still be inside the transaction |

Read them from the `LakesPool` class, for every driver. Its static methods read `DATABASE_URL` and `DB_DRIVER` (or `database-config.ts`) and never open a pool: before the first query, or with a driver that has no pool open, they give the settings the pool will get and 0 connections.

```ts
import { LakesPool } from '@blm/lakesorm';

LakesPool.settings();   // { connectionString, driver: 'pgsql', size: 10, waitTime: 'infinite', stayOpen: true, keepAlive: true, exitWhenIdle: true }
LakesPool.stats();      // { size: 10, waitTime: 'infinite', open: 3, idle: 2, waiting: 0 }

// DB_DRIVER=mysql
LakesPool.settings();   // { connectionString, driver: 'mysql', size: 10, waitTime: 10, ... }
LakesPool.stats();      // { size: 10, waitTime: 10, open: 0, idle: 0, waiting: 0 }
```

Without `DATABASE_URL` or `DB_DRIVER`, both throw a `ConfigurationError`.

- All queries share the pool of `DATABASE_URL`, opened by the first query. Models and builders are never given a pool.
- With a `src/database/lakes/database-config.ts`, the write database of its `writes` takes the place of `DATABASE_URL`, and reads can go to its read replicas, each with a pool of its own: see [Database configuration](#database-configuration-write-databases-and-read-replicas).
- `DATABASE_URL` is read each time a query is built, so it only has to be set before the first query, not before the models are created.
- A query builder's `execute()`, a model query, `DB.rawQuery()` and `DB.table()` each borrow a connection for one query; a transaction (`DB.transaction()`, `DB.beginTransaction()`, `TransactionBuilder`, a migration) keeps one for all its queries.
- The CLI closes the pool when a command finishes, and exits with code 1 when a command fails.

### The shared pool

Every query of an application goes through one connection pool per `DATABASE_URL`: the shared pool. `LakesPool` creates it once and keeps it; models, query builders, `DB.table()`, `DB.rawQuery()` and transactions all use it, and none of them is ever given a pool or creates one.

#### How the shared pool is created

Importing a model, or creating a model or a builder, opens nothing. The pool is created by the first query:

1. The query asks its `LakesPool` connection where to run. Outside a transaction, the answer is `LakesPool.pool(DATABASE_URL)`.
2. `LakesPool` looks for the pool of that `DATABASE_URL`. The first time there is none, so `LakesPool.open()` creates it:
   - it checks `DATABASE_URL` (a URL that can't be parsed is a `ConfigurationError`);
   - it reads `CONNECTION_LIMIT` (the most connections open at once, 10 by default) and `CONNECTION_WAIT_TIME` (how long a query waits for a connection);
   - it creates the pg pool with those settings: idle connections stay open, with TCP keep-alive, and they don't keep the process running once its work is done.
3. The pool is kept, by its `DATABASE_URL`. Every later query finds it there and uses the same pool.

The pool opens its connections as queries need them, up to `CONNECTION_LIMIT`, and keeps them open for the next queries. `DB.disconnect()` ends the pool; the next query creates a new one the same way.

```mermaid
flowchart LR
  Q["<b>First query</b><br/><code>model, builder, DB.rawQuery()</code>"]
  L["<b>LakesPool.pool()</b><br/><code>DATABASE_URL</code>"]
  K{"Pool already<br/>open?"}
  O["<b>LakesPool.open()</b><br/><code>CONNECTION_LIMIT, CONNECTION_WAIT_TIME</code>"]
  R["<b>Kept by its URL</b><br/><code>for every later query</code>"]
  P["<b>Shared pool</b><br/><code>up to CONNECTION_LIMIT connections</code>"]
  Q --> L --> K
  K -->|yes| P
  K -->|"no: first query, or after DB.disconnect()"| O --> R --> P
  style Q fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style L fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style K fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style O fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style R fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style P fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

#### Models

A model query (`userTable.where(...)`, `userTable.create(...)`, `DB.table('logs')...`) makes a query builder, which sends the SQL on the shared pool. The pool lends the query one open connection and takes it back as soon as the query is done, ready for the next one. The rows come back with camelCase keys, encrypted columns decrypted.

```mermaid
flowchart LR
  A["<b>Model</b><br/><code>userTable.where(...).get()</code>"]
  B["<b>Query builder</b><br/><code>its LakesPool connection</code>"]
  C["<b>Shared pool</b><br/><code>lends one connection</code>"]
  D["<b>PostgreSQL</b><br/><code>one query</code>"]
  A --> B --> C --> D
  D -.->|"connection given back; rows camelCase, decrypted"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

#### Query builders

A builder made with `createQuery()`, `selectQuery()`, `updateQuery()`... uses the pool only when it runs. `build()` gives the SQL and its params without touching the pool; `execute()` (or `get()` / `first()`) sends them on the shared pool, on one borrowed connection, like a model query.

```mermaid
flowchart LR
  A["<b>Query builder</b><br/><code>createQuery().values(...)</code>"]
  B["<b>SQL & params</b><br/><code>build(): no connection</code>"]
  C["<b>Shared pool</b><br/><code>execute(): lends one connection</code>"]
  D["<b>PostgreSQL</b><br/><code>one query</code>"]
  A --> B --> C --> D
  D -.->|"connection given back; typed rows"| A
  style A fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style B fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style C fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

#### Raw queries

`DB.rawQuery(sql, params)` sends the SQL and its params on the shared pool, on one borrowed connection, exactly like a builder. The rows get camelCase keys; nothing is decrypted, since raw SQL has no model to say which columns are encrypted.

```mermaid
flowchart LR
  A["<b>DB.rawQuery()</b><br/><code>sql, params</code>"]
  B["<b>RawQueryBuilder</b><br/><code>its LakesPool connection</code>"]
  C["<b>Shared pool</b><br/><code>lends one connection</code>"]
  D["<b>PostgreSQL</b><br/><code>one query</code>"]
  A --> B --> C --> D
  D -.->|"connection given back; rows camelCase, not decrypted"| A
  style A fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

#### Transactions

A transaction can't borrow a connection query by query: `BEGIN`, its queries and `COMMIT` must all run on the same connection. So it takes one connection from the shared pool and keeps it until it ends:

1. `DB.transaction()` (or `DB.beginTransaction()`) takes one connection from the shared pool and sends `BEGIN` on it.
2. Every query made inside it (models, builders, `DB.table()`, `DB.rawQuery()`), however deep the calls go, runs on that connection instead of the pool. A nested `DB.transaction()` is a savepoint on the same connection.
3. `COMMIT` when the work succeeds, `ROLLBACK` when it throws.
4. The connection goes back to the shared pool, open, for the next query. If `COMMIT` or `ROLLBACK` itself failed, the connection may still be inside the transaction, so it is closed instead.

Meanwhile, queries made outside the transaction keep using the other connections of the pool. `TransactionBuilder` and each migration work the same way: they take their own connection from the shared pool for `BEGIN ... COMMIT` and give it back at the end.

```mermaid
sequenceDiagram
  participant Code as Your code
  participant Pool as Shared pool
  participant Tx as Transaction connection
  participant PG as PostgreSQL
  Code->>Pool: DB.transaction(work)
  Pool->>Tx: lends one connection, kept until the end
  Tx->>PG: BEGIN
  Code->>Tx: userTable.create(...) inside work
  Tx->>PG: INSERT ...
  Code->>Tx: DB.rawQuery(...) inside work
  Tx->>PG: UPDATE ...
  Tx->>PG: COMMIT (ROLLBACK if work throws)
  Tx->>Pool: connection given back, open
  Pool-->>Code: what work returns
  Note over Code,Pool: a query made outside the transaction meanwhile borrows another connection of the pool
```

### Database configuration: write databases and read replicas

Without configuration, every query runs on `DATABASE_URL`. A project can instead describe its databases in **`src/database/lakes/database-config.ts`**, next to `ctl.ts`:

- the **write database** (`writes`), where every change goes: required;
- the **read replicas** (`replicas`), where `SELECT` queries go: optional;
- the settings that otherwise come from `.env`: `driver`, `appKey`, `connectionLimit`, `connectionWaitTime`;
- **sticky sessions** (`sticky`, `stickySeconds`): a read that follows a write goes to the write database.

`LakesPool` loads the file by itself, from the project's working directory (like the migrations), the first time it needs a setting: the driver, `APP_KEY`, the pool size or a database. So even an encryption made before any query has its key. The file is loaded once per process: **restart the application after changing `.env`**. Importing it earlier, in the application's entry file, also works. Delete the file to go back to `.env` alone.

#### Creating it: `bun run lakes database --config`

```bash
bun run lakes database --config           # or -c: each database given by host, port, username, password, database
bun run lakes database --config --url     # or -c -u: each database given by its URL
bun run lakes database --config --force   # replaces a database-config.ts that is already there
bun run lakes database --config --remove-replicas   # or -c -r: removes the read replicas from database-config.ts and .env
```

The command does two things:

1. It writes `src/database/lakes/database-config.ts`. It refuses to replace one that is already there, unless `--force` is given. By default each database is given by its parts:

   ```typescript
   // src/database/lakes/database-config.ts
   import { defineDatabaseConfig } from "@blm/lakesorm";

   export default defineDatabaseConfig({
     driver: process.env.DB_DRIVER,                         // pgsql, the only driver supported
     appKey: process.env.APP_KEY,                           // encrypted columns and ids: bun run lakes key -g writes it in .env
     connectionLimit: process.env.CONNECTION_LIMIT,         // connections each pool keeps open at most: 10 when not set
     connectionWaitTime: process.env.CONNECTION_WAIT_TIME,  // seconds a query waits for a connection, or 'infinite' (when not set)

     // the write database: required
     writes: [
       {
         host: process.env.DB_HOST,
         port: process.env.DB_PORT,          // 5432 when it is not set
         username: process.env.DB_USERNAME,
         password: process.env.DB_PASSWORD,
         database: process.env.DB_DATABASE,
       },
     ],

     // the read replicas: left out while their variables are empty
     replicas: [
       {
         host: process.env.DB_READ_HOST,
         port: process.env.DB_READ_PORT,
         username: process.env.DB_READ_USERNAME,
         password: process.env.DB_READ_PASSWORD,
         database: process.env.DB_READ_DATABASE,
       },
     ],

     sticky: true,
     stickySeconds: 1,
   });
   ```

   With `--url`, the write database and the read replica are both given by URL:

   ```typescript
   writes:   [{ url: process.env.DATABASE_URL }],
   replicas: [{ url: process.env.DATABASE_READ_URL }],
   ```

   Both forms can be mixed in one file, and a value can be written in the file itself instead of read from `.env` (`connectionLimit: 20`).

2. It adds the variables the file reads to `.env` (and creates `.env` if there is none). A variable that `.env` already sets is never changed, and no value is printed:

   | Variables | Added as |
   |---|---|
   | `DB_DRIVER`, `APP_KEY`, `CONNECTION_LIMIT`, `CONNECTION_WAIT_TIME` | `pgsql`, empty (fill it with `bun run lakes key -g`), `10`, `infinite` |
   | `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` | Filled from `DATABASE_URL` when it is set (user name and password decoded), so the project keeps the same database; empty otherwise |
   | `DB_READ_HOST`, `DB_READ_PORT`, `DB_READ_USERNAME`, `DB_READ_PASSWORD`, `DB_READ_DATABASE` | Empty (`DB_READ_PORT=5432`) |
   | With `--url`: `DATABASE_URL`, `DATABASE_READ_URL` | `DATABASE_URL` only when it is not set; `DATABASE_READ_URL` empty |

   Values are written so that Bun reads them back unchanged (`$`, `#`, quotes and spaces included). When the write database's variables end up empty, the command warns: `the write database of ./src/database/lakes/database-config.ts is empty: set DB_HOST, DB_USERNAME, DB_DATABASE in .env`.

Then fill `.env`:

```bash
# the write database (filled from DATABASE_URL by the command when it was set)
DB_HOST=127.0.0.1
DB_PORT=5432
DB_USERNAME=app
DB_PASSWORD="p@ss:word"      # as it is: LakesORM percent-encodes the user name and password
DB_DATABASE=my_app

# the read replica: while these are empty, every query goes to the write database
DB_READ_HOST=replica-host
DB_READ_PORT=5432
DB_READ_USERNAME=app
DB_READ_PASSWORD="p@ss:word"
DB_READ_DATABASE=my_app
```

#### The settings

| Setting | Instead of | When it is left out or empty |
|---|---|---|
| `driver` | `DB_DRIVER` | `DB_DRIVER` of `.env`; with neither, a `ConfigurationError` at the first query |
| `appKey` | `APP_KEY` | `APP_KEY` of `.env`; with neither, encrypting is a `ConfigurationError` (a project without encryption needs none) |
| `connectionLimit` | `CONNECTION_LIMIT` | `CONNECTION_LIMIT` of `.env`, else 10 |
| `connectionWaitTime` | `CONNECTION_WAIT_TIME` | `CONNECTION_WAIT_TIME` of `.env`, else `'infinite'` |

The values are checked as the variables are: `connectionLimit: 'ten'` is a `ConfigurationError`.

#### The write database: required

- With a `database-config.ts`, `writes` must give a database: `DATABASE_URL` is not used in its place. If `writes` is empty or left out, or the variables of its databases are not set, **every query fails** with a `ConfigurationError` that says what to set:

  ```text
  LakesORM: ./src/database/lakes/database-config.ts has no write database: its writes are empty, or the variables
  they read are not set. Set them in .env (DB_HOST, DB_USERNAME, DB_PASSWORD, DB_DATABASE, or DATABASE_URL with
  --url), or list the database in writes: { host, port, username, password, database } or { url }
  ```

- A write database set only in part (a host but no username, for example), or with a port that is not a number, is a `ConfigurationError` that names it (`write database 1 in ./src/database/lakes/database-config.ts has no username`).
- Every change runs on the **first** write database. When it can't be reached (connection refused, unknown host, server shutting down) or has turned read-only (a primary demoted to standby), the query fails with a `ConnectionError` (or `QueryError`) and the next queries go to the next write database: list a standby there, to be used once it is promoted. The failed query is not sent again. A wrong password or a busy pool does not move the writes. A write database whose variables are all empty is skipped.

#### Read replicas

- `SELECT` queries go to the replicas in turn, one query each.
- A replica whose host, username and database are all empty (or whose `url` is empty) is left out. **With no replica left, or `replicas` empty, every query goes to the write database.**
- A replica set only in part, or with a wrong port or URL, is left out too, with a warning that never shows the password.
- Each database gets a pool of its own, with the same settings (`connectionLimit`, `connectionWaitTime`); `DB.disconnect()` ends them all. `LakesPool.settings()` and `LakesPool.stats()` are those of the write database.

#### Removing the replicas: `--remove-replicas`

```bash
bun run lakes database --config --remove-replicas   # or -c -r
```

- With a `database-config.ts` already there, its `replicas` list becomes `replicas: []`; the rest of the file (your settings, your write databases, your comments) is kept as it is, and `--force` is not needed. A `replicas` that is not a list written in the file (`replicas: myReplicas`) is refused: set it to `[]` by hand.
- Without one (or with `--force`, which replaces it), the file is written as `--config` writes it, with `replicas: []`, and `.env` gets the same variables minus the replica ones.
- Then the replica variables are removed from `.env`: `DB_READ_*`, `DATABASE_READ_URL`, `DATABASE_READ_URL_2`..., and any other variable the removed replicas read (`process.env.MY_REPLICA`). A variable that `database-config.ts` still reads elsewhere is kept. Every other line of `.env` stays as it is, and no value is printed.
- From then on, every query goes to the write database. Restart the application to load the new configuration.

#### Where each query runs

| Query | Runs on |
|---|---|
| `execute()`, `get()`, `first()`, `firstOrFail()`, `count()`, `exists()`, `pluck()`, `paginate()` of models, `DB.table()` and SELECT builders; `withOnly()` and its relations | A read replica |
| `create()`, `insert()`, `update()`, `delete()`, upserts, `insertUsing()` | The write database |
| `DB.rawQuery()` (it may write), schema builders, migrations, `TransactionBuilder` | The write database |
| Every query inside `DB.transaction()` or after `DB.beginTransaction()`, reads included | The transaction's connection, on the write database, so the reads see its writes |
| A SELECT that follows a write (sticky sessions) | The write database |
| A SELECT with `usePrimary()` | The write database |

#### Sticky sessions

A replica receives the writes a little later (replication lag), so a read made right after a write could miss it. With sticky sessions (`sticky: true`, the default), **a read that follows a write goes to the write database**:

- **Inside `DB.sticky(work)`**: once `work` has written (an insert, update, delete, upsert, `DB.rawQuery()`, a transaction...), every read that follows in `work` goes to the write database, until `work` ends. Wrap each request in one: requests don't share their session, so a write in one request does not move the reads of another.

  ```typescript
  Bun.serve({
    fetch: (request) => DB.sticky(() => handle(request)),
  });

  // inside handle():
  await userTable.create({ email, role: 'vip' });                    // write database
  const user = await userTable.where('email', email).first();        // write database: it follows a write
  ```

- **Outside `DB.sticky()`** (scripts, jobs, a request that is not wrapped): every read made within `stickySeconds` (1 by default) of the last write goes to the write database; after that, the replicas again.
- A read is not a write: reads, and `usePrimary()` reads, don't make the next reads sticky.
- `sticky: false` sends every read to the replicas, also right after a write.

`usePrimary()` sends one read to the write database, whatever the session:

```typescript
const user = await userTable.selectQuery().usePrimary().where('email', email).first();
const withOrders = await userTable.selectWithQuery().withOnly(userTable.orders()).usePrimary().execute();
```

#### Errors and warnings

| When | What you get |
|---|---|
| `writes` empty, or its variables not set | `ConfigurationError` at every query: `... has no write database ...` |
| A write database set only in part, or a bad port or URL | `ConfigurationError` that names it |
| A replica set only in part, or a bad port or URL | A warning, once; reads leave it out |
| A database that can't be reached | `ConnectionError` that names its host (never the password) |
| `database-config.ts` that can't be loaded, or has no default export | `ConfigurationError` that names the file |
| `bun run lakes database --config` with a `database-config.ts` already there | Refused (exit code 1); add `--force` |
| `bun run lakes database --config` leaving the write variables empty | A warning that names the variables to set |
| `bun run lakes database --config --remove-replicas` on a file whose `replicas` is not a list (`replicas: myReplicas`) | Refused (exit code 1): set it to `[]` by hand and remove its variables from `.env` |

## Folders and Files Command Setup

Before runing any commands, please add this to your package.json

```typescript
// Then add the lakes command to your existing package.json.
{
  "scripts": {
    "lakes": "bun run ./src/database/lakes/ctl.ts"
    }
}
```

Before using the foreign key

```typescript
// Then add this in your tsconfig.json
"compilerOptions": {

    //....

    "paths": {
        "src/*": ["./src/*"],
        "@lakes/*": ["./src/database/lakes/*"]
        }
}
```

```bash

# Create  these folders and inside them create the file named ctl.ts
./
└── src/
    └── database/
        └── lakes/
            └── ctl.ts


# please copy this in the ctl.ts file

#. All migration files and Repository files will be in lakes directory, migration direction and tables directory respectively

```

To initialize the command layer, you need to configure the Lakecopy the code below in the ctl.ts file


```typescript
// ctl.ts

import { LakesCtlService, LakesServiceProvider, lakesOrmCtl } from '@blm/lakesorm';

// Instantiate the ORM Provider
const lakesProvider = new LakesServiceProvider();

// Get the LakesCtlService
const lakesCtl: LakesCtlService = lakesProvider.getLakesCtlOf();

// Import the ORM commands
const OrmCtl = lakesOrmCtl(lakesCtl);

```

## Key Commands

Help commands
```bash
bun run lakes --help
```


Create a table's Repository, table's interface in one file and the migration file
```bash
bun run lakes table --create User
```
Or short format
```bash 
bun run lakes table -c User
```


Delete a table's Repository, table's interface in one file and the migration file
```bash
bun run lakes table --delete User
```
Or short format
```bash
bun run lakes table -d User
```


Migration system initialised (Just needed to run once Or Never)
```bash
bun run lakes migrate --init
```
Or short format
```bash
bun run lakes migrate -i
```

Migration status
```bash
bun run lakes migrate --status
```

Or short format
```bash
bun run lakes migrate -s
```

Run the migration up to the Database
```bash
bun run lakes migrate --up
```

Or short format
```bash
bun run lakes migrate -u
```
Run the migration down to the Database
```bash
bun run lakes migrate --down
```
Or short format
```bash
bun run lakes migrate -d
```
Generate the `APP_KEY` of encrypted columns and ids, and write it in `.env`
```bash
bun run lakes key -g            # --generate: fills APP_KEY in .env (adds the line, or creates .env)
bun run lakes key -g --force    # replaces an APP_KEY that is already set
bun run lakes key -s            # --show: prints a new key and writes nothing
```
`key -g` refuses to replace an `APP_KEY` that is already set: everything encrypted with it would become unreadable. Add `--force` only for a key that has never encrypted real data. The key is not printed when it is written.

Configure the databases: write `src/database/lakes/database-config.ts` (next to `ctl.ts`), with the settings, the write database and the read replicas, and add the variables it reads to `.env`; see [Database configuration](#database-configuration-write-databases-and-read-replicas)
```bash
bun run lakes database --config           # or -c: each database given by host, port, username, password, database
bun run lakes database --config --url     # or -c -u: the write database and the read replica given by URL
bun run lakes database --config --force   # replaces a database-config.ts that is already there
bun run lakes database --config --remove-replicas   # or -c -r: removes the read replicas from database-config.ts and .env
```
`database --config` refuses to replace a `database-config.ts` that is already there, never changes a variable `.env` already sets, and warns when the write database's variables are left empty: with that file, the write database is required.

### What `table -c User` writes

Run the CLI from the project root: it reads and writes files under `./src/database`.

| File | Content |
|---|---|
| `src/database/lakes/tables/user.ts` | The `User` interface (`id`, `createdAt`, `updatedAt`) and the `UserTable` model, on table `users`. Add your columns to both the interface and the migration. |
| `src/database/lakes/migration/2026_12_21_100000_create_user.ts` | A migration that creates the table with `id SERIAL`, `created_at` and `updated_at`, and drops it on rollback. |
| `src/database/lakes/interfaces/schema.ts` | Regenerated: `DatabaseSchema` (one key per table: `user`, `order`...) and `ColumnNames<T>`. Don't edit it by hand. |
| `src/database/data/database.json` | The list of tables the CLI created. Commit it with the rest. |

- The name is lowercased and an s is added: `table -c User` gives table `users`; `table -c OrderItem` gives file `orderitem.ts`, model `OrderitemTable` and table `orderitems`. Use one word, or rename the class and table in the generated file.
- Foreign keys also add the s (`foreignKey: { table: 'user' }` references `users`), so give tables plain +s plurals.
- `table -c` refuses a table that already exists. `table -d` deletes only the files: the table stays in the database until a migration drops it, so roll back first.

### Two ways to use a table

Each table of the database has an interface: the TypeScript type of one row. With it, a table is used in one of two ways, and both send their queries through the same query builder:

- **A model and its interface**, as `UserTable` and `User`: a class that extends `BaseModel<User>` holds the table's settings and relations, and you query it from the model ([Model queries](#model-queries): `userTable.where(...)`).
- **The interface only**, with no class: `DB.table<Log>('logs')` queries the table, typed by the interface, with its settings passed as options ([DB queries](#db-queries)).

```mermaid
flowchart TB
  subgraph M["Model + interface"]
    M1["<code>interface User { ... }</code><br/><code>class UserTable extends BaseModel#lt;User#gt;</code>"] --> M2["<code>userTable.where(...)</code><br/>Model queries · builders"]
  end
  subgraph I["Interface only"]
    I1["<code>interface Log { ... }</code><br/>no class"] --> I2["<code>DB.table#lt;Log#gt;('logs').where(...)</code><br/>DB queries, typed"]
  end
  subgraph N["No interface"]
    N1["nothing to write"] --> N2["<code>DB.table('logs').where(...)</code><br/>DB queries, any column"]
  end
  M2 --> Q["the same query builder → SQL & params → PostgreSQL"]
  I2 --> Q
  N2 --> Q
  style M fill:#e3f6f3,stroke:#0d9488
  style I fill:#fff4e2,stroke:#d97706
  style N fill:#f1f5f9,stroke:#64748b
  style Q fill:#f8fafc,stroke:#cbd5e1
```

| | Model + interface | Interface only | No interface |
|---|---|---|---|
| What you write | `interface Log` and a class `extends BaseModel<T>` | `interface Log` | Nothing |
| How a query starts | `userTable` | `DB.table<Log>('logs')` | `DB.table('logs')` |
| Column names and values | Checked by the compiler | Checked by the compiler | Any name; rows are `Record<string, any>` |
| Relations, `with()` | Yes: `hasMany()`, `belongsTo()` in the class | No | No |
| Encrypted columns and ids | Class fields `encryptedColumns`, `encryptedIds` | Options: `{ encryptedColumns, encryptedIds }` | Options, as for an interface |
| `updated_at` on update | Always set | Only with `{ timestamps: true }` | Only with `{ timestamps: true }` |
| Generated by `table -c` | Yes: the model, its interface and a migration | No: write the interface yourself | - |
| Documented in | [Model queries](#model-queries), [Builder queries](#builder-queries) | [DB queries](#db-queries) | [DB queries](#db-queries) |

An interface only: write the interface in any file of your project, and give it to `DB.table<Log>()`. Every model query works there: `where()`, `find()`, `create()`, `join()`, `paginate()`, [aliases](#aliases).

```typescript
// src/database/lakes/interfaces/log.ts: an interface, no model class
export interface Log {
  readonly id?: number;
  level: string;
  message: string;
  createdAt?: Date;
}

// anywhere in the application
import { DB } from '@blm/lakesorm';
import type { Log } from '../database/lakes/interfaces/log';

const logs = DB.table<Log>('logs');                  // typed by Log
await logs.create({ level: 'error', message: 'disk full' });
const errors = await logs.where('level', 'error').latest().limit(50).get();
// SELECT * FROM logs WHERE level = $1 ORDER BY created_at DESC LIMIT 50

logs.where('lvl', 'error');                          // compile error: lvl is not a column of Log

// the interface of a model works too: DB.table<User>('users') queries users without UserTable
const john = await DB.table<User>('users').firstWhere('email', 'john@doe.com');
```

- Choose a model for the tables your application works with every day: relations (`with()`), settings kept in one place, and the CLI writes it for you.
- Choose an interface only for tables you only read or write a little (logs, sessions, a table of another application): no class to keep, and the columns are still checked.
- The table itself is created by a migration either way. `bun lakes table -c Log` writes the migration with the model; for an interface-only table, write the migration by hand, or keep only the interface of what the CLI wrote.

### How migrations run

```bash
$ bun run lakes migrate -u
Running migration: users
Completed: users (14ms)

Migration summary:
  OK users (14ms)

$ bun run lakes migrate -s
Executed migrations:
  [x] users

Pending migrations:
  [ ] orders
```

- Every `.ts` file in `src/database/lakes/migration/` is a migration. It exports a class named `Migration` with `up()` and `down()`, a `name` and a `timestamp`. Migrations run in `timestamp` order.
- What ran is recorded by `name` in the `schema_migrations` table, so every migration needs its own name: two with the same name stop the run (`Duplicate migration name`).
- `migrate -i` creates the tracking tables; the other `migrate` commands create them too when they are missing.
- `migrate -d` rolls back one migration, the last one that ran. Run it again to go further back. If that migration's file is gone, the rollback is refused (restore the file first) instead of being skipped.
- One run at a time: a lock in `schema_migrations_lock` makes a second run fail with `could not acquire the migration lock: another migration may be running`. A lock left by a crashed run expires after 10 minutes.
- Each migration runs in its own transaction: everything its `up()` or `down()` does (`createTable().execute()`, `alterTable()`, `DB.rawQuery()`, model calls) runs inside it. A failing migration is rolled back whole and not recorded, and the run stops there; the ones before it stay applied. Fix the file and run `migrate -u` again.
- Statements PostgreSQL refuses inside a transaction, such as `CREATE INDEX CONCURRENTLY`, cannot be used in a migration.

## Some Migration codes (Don't copy this code)

```mermaid
flowchart LR
  A["<b>Migration</b><br/><code>up() / down()</code>"]
  B["<b>Schema builder</b><br/><code>createTable(), alterTable()</code>"]
  C["<b>SQL</b><br/><code>CREATE TABLE ...</code>"]
  D["<b>Database</b><br/><code>PostgreSQL</code>"]
  A --> B --> C --> D
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

Some code are auto-generatated for you in the migration file, you have to add only the column like :  

Please remember that Tables' Interfaces needed to be configured/set first before working on the migration files

```typescript

// These types mirror your actual database tables
export interface User {
  readonly id? : number,
  firstName: string,
  lastName: string,
  telephone: string,
  createdAt?: Date,
  updatedAt?: Date,
}

```

This just a example of migration (part of it actualy)

```typescript

// src/database/lakes/migration/2026_09_30_121851_create_user.ts

// Run your schema changes here
public async up(): Promise<User | null> {
          
    return new UserTable().createTable()
        .addColumn('id', 'SERIAL', { primaryKey: true })  // default comes with the migration file
        .addColumn('firstName', 'TEXT') // to be added as you set your Interface
        .addColumn('lastName', 'TEXT')  // to be added as you set your Interface
        .addColumn('telephone', 'TEXT', {unique: true, nullable: false})  // to be se by you
        .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'}) // default comes with the migration file
        .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'}) // default comes with the migration file
        .execute();
}

```

Example of add Generated Column and Foreign Key

```typescript

// src/database/lakes/migration/2026_09_30_121783_create_order.ts

// Run your schema changes here
public async up(): Promise<Order | null> {
          
    return new OrderTable().createTable()
        .addColumn('id', 'SERIAL', { primaryKey: true })
        .addColumn('quanty', 'INT', {nullable: false})
        .addColumn('price', 'INT', {nullable: false})
        .addGeneratedColumn('total', 'INT', ['quanty','price'], 'quanty * price')
        .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
        .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
        .addColumn('userId', 'INT', { foreignKey: {table: 'user', column: 'id'}})
        .execute();
}

```

Changing a table later: write a migration file by hand in `src/database/lakes/migration/` with `alterTable()`. Give it its own `name` and a later `timestamp`: migrations are tracked by name, so a second one named `'users'` would count as already run. Add the new attribute to the interface first, since `addColumn()` and `addIndex()` only accept the interface's attributes (`dropColumn()` takes any name).

```typescript

// src/database/lakes/migration/2026_12_22_090000_alter_user.ts

import { AbstractMigration } from "@blm/lakesorm";
import { UserTable, type User } from "../tables/user";

export class Migration implements AbstractMigration<User> {

  protected name: string = 'users_add_email';
  protected timestamp: number = 20261222090000;

  public async up(): Promise<User | null> {
    return new UserTable().alterTable()
      .addColumn('email', 'VARCHAR(255)', { unique: true })
      .addIndex('users_email_idx', ['email'])
      .execute();
    // ALTER TABLE users ADD COLUMN "email" VARCHAR(255) UNIQUE;
    // CREATE INDEX IF NOT EXISTS "users_email_idx" ON "users" ("email");
  }

  public async down(): Promise<User | null> {
    return new UserTable().alterTable()
      .dropColumn('email')
      .execute();
    // ALTER TABLE users DROP COLUMN "email";
  }
}

```

Schema builder reference (`createTable()`, `alterTable()`, `dropTable()` on every model):

| Method | On | What it does |
|---|---|---|
| `addColumn(name, type, options?)` | create, alter | Adds a column; the camelCase name becomes snake_case |
| `addGeneratedColumn(name, type, dependsOn, expression)` | create, alter | `GENERATED ALWAYS AS (expression)`, always `NOT NULL` |
| `addIndex(name, columns)` | create, alter | `CREATE INDEX IF NOT EXISTS` on the columns |
| `dropColumn(name)` | alter | Drops a column |
| `execute()` / `build()` | all | Runs the statement / returns the SQL without running it |
| `dropTable().execute()` | model | `DROP TABLE IF EXISTS ... CASCADE` |

`addColumn` options:

| Option | Default | SQL |
|---|---|---|
| `nullable` | `true` | `false` adds `NOT NULL` |
| `primaryKey` | `false` | `PRIMARY KEY` |
| `unique` | `false` | `UNIQUE` |
| `default` | none | `DEFAULT value`, written into the SQL as is: quote strings yourself, e.g. `default: "'pending'"` |
| `defaultFn` | none | `'NOW()'`, `'CURRENT_DATE'`, `'gen_random_uuid()'` or `'uuidv7()'` |
| `foreignKey` | none | `{ table, column, onDelete?, onUpdate? }`: `table` is the schema's table key (`'user'`), the ORM adds the s (`REFERENCES users`). Actions: `NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL`, `SET DEFAULT` |

Column types: `UUID`, `SERIAL`, `INT`, `VARCHAR(255)`, `TEXT`, `DATE`, `BOOLEAN`, `TIMESTAMP`, `TIMESTAMP WITH TIME ZONE`, `JSON`, `JSONB`.

- Generated columns need PostgreSQL 18 or later: the builder writes `GENERATED ALWAYS AS (...)` without `STORED`, which PostgreSQL 18 makes a virtual column; versions 17 and earlier reject it.
- Mark generated columns `readonly` in the interface (`readonly total?: number`): `create()` then doesn't ask for them and `update()` refuses them.

Exemple of Insert

```typescript

// src/controller/user-controller.ts

// Insert One
const insertQuery = await userTable.createQuery()
    .values({
      firstName: 'John',
      lastName: 'Kwena',
      telephone: "24398321432141",
      createdAt: new Date(),
      updatedAt: new Date()
    })
  .execute();


//  Multible insert or builk insert
const insertBulkQuery = await userTable.insertQuery()
  .values(
    [
      {
        firstName: 'Linda',
        lastName: 'Zhone',
        telephone: "24398321432142"
      },
      {
        firstName: 'Kakule',
        lastName: 'Bahati',
        telephone: "243983214321413"
      }
    ],
  )
  .execute();



// upsert Query
const upserted = await userTable.upsertQuery()
    .values(
      [
        {
          firstName: 'Linda',
          lastName: 'Zhone',
          telephone: "24398321432142"
        },
        {
          firstName: 'Kakule',
          lastName: 'Bahati',
          telephone: "243983214321413"
        }
      ]
    )
    .conflictOn('telephone') // these column must have unique constrain set
    .doUpdateSet('firstName', 'lastName', 'telephone')
    .execute()

console.log(upserted);

```


Example of ORM Transactions with `TransactionBuilder` (to call models directly in a transaction, see [DB.transaction()](#transactions-dbtransaction)):

```typescript 

// src/controller/user-controller.ts

// add this to your code

const userTable: UserTable = new UserTable();

const orderTable: OrderTable = new OrderTable();

try {
        
  // 1. Initialize the Transaction Builder
  const txBuilder = new TransactionBuilder();

  // start the Transaction
  await txBuilder.begin();

  // --- Define the Transaction Logic ---

  // Operation 1: Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 1: Inserting user...");

    const insertQuery: BuiltQuery = userTable.createQuery()
      .values({
        firstName: 'John',
        lastName: 'Kwena',
        telephone: "24398321432141",
        createdAt: new Date(),
        updatedAt: new Date()
      })
      .build();

    await c.query(insertQuery.sql, insertQuery.params);

  });

  // Operation 2: Bulk Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 2: Bulk Inserting user...");

    // // Usage Multible insert
    const insertBulkQuery = userTable.insertQuery()
      .values(
        [
          {
            firstName: 'Linda',
            lastName: 'Zhone',
            telephone: "24398321432142"
          },
          {
            firstName: 'Kakule',
            lastName: 'Bahati',
            telephone: "243983214321413"
          }
        ],
      )
      .build();

      await c.query(insertBulkQuery.sql, insertBulkQuery.params);

  });

  // Operation 3: Insert related data (Simulate a failure for testing rollback)
  // txBuilder.addOperation(async (c) => {
  //     console.log("-> Step 3: Inserting order...");
  //     // Simulate an error condition if needed:
  //     // throw new Error("Simulated database failure!"); 
  //     await c.query('INSERT INTO orders (user_id) VALUES (1)');
  // });

  // Operation 3: Bulk Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 2: Bulk Inserting user...");

    // // Usage Multible insert
    const insertBulkQuery = orderTable.insertQuery()
      .values(
        [
          {
            quanty: 2,
            price: 200,
            userId: 1,
            createdAt: new Date(),
            updatedAt: new Date()
          },
          {
            quanty: 5,
            price: 600,
            userId: 1,
            createdAt: new Date(),
            updatedAt: new Date()
          }      
        ],
    )
    .build();

    await c.query(insertBulkQuery.sql, insertBulkQuery.params);
        
  });



  // 3. Execute the transaction block
  const result = await txBuilder.commit();
  console.log("✅ Final Result:", result);


} catch (error) {
  console.error("❌ FATAL ERROR: The entire process failed.", error);
}  
```


Example of relationship

```typescript

// Run your schema changes here

// src/database/lakes/tables/user.ts

import type { belongsTo } from "@blm/lakesorm";

/*
* User Table 
*/
@Singleton
@Injectable()
export class UserTable extends BaseModel<User>{

  protected override tableName = 'users';
  // column to encrypt
  protected override encryptedColumns: ColumnNames<User>[] = [];
  // column to hide
  protected override hidden : ColumnNames<User>[] = [];
          
  constructor()
  {
    super('users');
  }

   // add the code below in your table base model

  /**
   * A function that defines the relationship configuration for an Order entity.
   * 
   * @param targetModel The model that the Order relates to (the Order).
   * @returns The relationship configuration object.
   */
  public Orders(): belongsTo<Order> {
    
    return {
      targetModel: new OrderTable(),
      foreignKey: 'userId',
      type: 'one'
    }
  }
    
    
    
} 



// src/controller/user-controller.ts

// add this to your code

const userTable: UserTable = new UserTable();

// user it like this
const usersOrder = await userTable.selectWithQuery().withOnly(userTable.Orders()).selectAll().execute();

console.log(usersOrder[0]);

// result
{
  id: 1,
  firstName: "John",
  lastName: "Kwame",
  telephone: "24398321432141",
  createdAt: 2026-10-10T08:51:27.978Z,
  updatedAt: 2026-10-10T08:51:27.978Z,
  orders: [
    {
      id: 1,
      quanty: 2,
      price: 200,
      total: 400,
      createdAt: 2026-10-10T08:51:27.984Z,
      updatedAt: 2026-10-10T08:51:27.984Z,
      userId: 1,
    }, {
      id: 2,
      quanty: 5,
      price: 600,
      total: 3000,
      createdAt: 2026-10-10T08:51:27.984Z,
      updatedAt: 2026-10-10T08:51:27.984Z,
      userId: 1,
    }
  ],
}
```

Example of Copy Id from another table and Insert, with `insertUsing()` (see [Models](#models)):

```typescript
// an order of 2 x 1900 for the user with this telephone
const inserted = await orderTable.insertUsing(
  ['userId'],
  userTable.select('id').where('telephone', '24398321432141'),
  { quanty: 2, price: 1900 },
);
// INSERT INTO orders (user_id, quanty, price)
//   SELECT source.*, $2, $3 FROM (SELECT id FROM users WHERE telephone = $1) AS source RETURNING *
// -> [ { id: 4, quanty: 2, price: 1900, total: 3800, createdAt: ..., updatedAt: ..., userId: 1 } ]
```

# Model queries

Queries that start from a model such as `userTable`: reading, joining, paginating, writing and loading relationships.

## Models

```mermaid
flowchart LR
  A["<b>Model</b><br/><code>userTable.where(...)</code>"]
  B["<b>Query builder</b><br/><code>QueryBuilder</code>"]
  C["<b>SQL & params</b><br/><code>WHERE email = $1</code>"]
  D["<b>Database</b><br/><code>pg pool</code>"]
  A --> B --> C --> D
  D -.->|"rows: camelCase keys, decrypted"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

A table model extends `BaseModel`, typed by the table's interface. Models are singletons, so every call goes through the one model instance: `userTable.find(1)`.

```typescript
// src/database/lakes/tables/user.ts
import { BaseModel, Injectable, Singleton, type Relation } from "@blm/lakesorm";
import { OrderTable, type Order } from "./order";
import { ProfileTable, type Profile } from "./profile";

@Singleton
@Injectable()
export class UserTable extends BaseModel<User> {

  protected override tableName = 'users';
  // the primary key column ('id' by default)
  protected override primaryKey: ColumnNames<User> = 'id';

  constructor() {
    super('users');
  }

  // relationships: name the related model and the foreign key.
  // Relation<User, Order>: declared on User, pointing at Order
  orders(): Relation<User, Order> {
    return this.hasMany(OrderTable, 'userId');        // orders.user_id = users.id
  }

  profile(): Relation<User, Profile> {
    return this.hasOne(ProfileTable, 'userId');       // one row instead of a list
  }
}

// src/database/lakes/tables/order.ts
export class OrderTable extends BaseModel<Order> {
  // ...
  user(): Relation<Order, User> {
    return this.belongsTo(UserTable, 'userId');       // orders.user_id = users.id
  }
}
```

Retrieving rows: a query of rows runs with `get()` (the same as `execute()`), and `first()` gives the first row, or null.

```typescript
const userTable = new UserTable();

await userTable.all();                                  // every row
await userTable.find(1);                                // by primary key -> row or null
await userTable.find(1, ['id', 'email']);               // only these columns
await userTable.findOrFail(1);                          // throws an Error when there is no row
await userTable.findMany([1, 2, 3]);                    // by several primary keys
await userTable.first();                                // the first row, or null
await userTable.firstWhere('email', 'john@doe.com');    // the first match, or null
await userTable.count();                                // the number of rows
await userTable.pluck('email');                         // ['john@doe.com', ...]

// where(column, value) means where(column, '=', value)
await userTable.where('role', 'admin')
  .where('age', '>', 18)
  .whereNull('deletedAt')
  .latest()                                             // ORDER BY created_at DESC
  .limit(10)                                            // LIMIT 10
  .get();

await userTable.where('role', 'admin').first();
await userTable.where('role', 'admin').firstOrFail();
await userTable.where('role', 'admin').exists();

// one page and the total: { data, total, perPage, currentPage, lastPage }
await userTable.paginate(15, 2);
await userTable.paginate(15, 2, userTable.where('role', 'admin'));

// limit() and offset() for one page by hand
await userTable.query().orderBy('id').limit(10).offset(20).get();
// SELECT * FROM users ORDER BY id ASC LIMIT 10 OFFSET 20
```

What `where()` accepts:

- Operators: `=`, `!=`, `<>`, `<`, `>`, `<=`, `>=`, `LIKE`, `ILIKE`, `@>`, `IS NULL`, `IS NOT NULL`. Any other operator throws; for `IN` use `whereIn()`, for JSON keys `whereJsonEquals()`.
- `where('deletedAt', null)` is `deleted_at IS NULL`, and `where('deletedAt', '!=', null)` is `IS NOT NULL`; `null` with another operator throws.
- `undefined` throws (`where('email') was given undefined`): a filter whose value is missing never turns into "no filter".
- Column and table names must be plain identifiers (`email`, `users.email`); `orderBy()` takes `ASC`/`DESC`, and `limit()`/`offset()` whole numbers of 0 or more.

By the content of a JSON column: `whereJsonContains()` and `whereJsonEquals()` start a query from the model, like `where()`. Here `settings` is a `JSONB` column (`settings?: Record<string, unknown> | null` in the `User` interface) holding `{ theme: 'dark', notifications: { email: 'weekly' } }`:

```typescript
// the JSON value contains this object (@>)
await userTable.whereJsonContains('settings', { theme: 'dark' }).get();
// SELECT * FROM users WHERE settings @> $1::jsonb          params: ['{"theme":"dark"}']

// a nested key equals a value: settings -> 'notifications' ->> 'email'
await userTable.whereJsonEquals('settings', ['notifications', 'email'], 'weekly').get();
// SELECT * FROM users WHERE settings -> $1::text ->> $2::text = $3    params: ['notifications', 'email', 'weekly']

// they chain like any query
await userTable.whereJsonContains('settings', { theme: 'dark' }).whereNull('deletedAt').latest().first();
// SELECT * FROM users WHERE deleted_at IS NULL AND settings @> $1::jsonb ORDER BY created_at DESC LIMIT 1
```

| Method | Matches |
|---|---|
| `whereJsonContains(column, value)` | Rows whose JSON contains `value`: every key and value it lists, at any depth (`@>`). The column must be `JSONB`. |
| `whereJsonEquals(column, path, value)` | Rows where the key reached by `path` (`['notifications', 'email']`) equals `value`. The value at the end of the path is read as text, so `'5'` and `5` both match `5`. |

- The key names and the value are sent as parameters, never written into the SQL, so they can come from user input.
- The column must be an attribute of the model's interface; the key names are not checked against it.
- Both also work on `query()`, `selectQuery()`, `selectWithQuery()` and `DB.table()` queries.

Joins: `orderTable.join(userTable, 'orders.userId', '=', 'users.id')` gives `INNER JOIN users ON orders.user_id = users.id`. You pass the model to join (or its class), which types the joined columns. The first column belongs to the table being queried, the second to the joined one; bare names get their table in front, and without an operator it is `=`. The two columns must have the same type.

```typescript
// INNER JOIN: orders with their user's columns in the same row
const paid = await orderTable.join(userTable, 'orders.userId', '=', 'users.id')
  .select('orders.id', 'orders.total', 'users.email')
  .where('status', 'paid')
  .latest('orders.createdAt')
  .get();
// SELECT orders.id, orders.total, users.email FROM orders INNER JOIN users ON orders.user_id = users.id
//   WHERE status = $1 ORDER BY orders.created_at DESC

// short form: bare columns, '=' by default, the model's class
await orderTable.join(UserTable, 'userId', 'id').get();

// LEFT JOIN: every user, with the order's columns or null; here, the users without any order
await userTable.leftJoin(orderTable, 'users.id', '=', 'orders.userId').whereNull('orders.id').get();

// RIGHT JOIN, CROSS JOIN, and chained joins
await orderTable.rightJoin(userTable, 'userId', 'id').get();
await orderTable.crossJoin(userTable).get();
await orderTable.join(userTable, 'userId', 'id').leftJoin(invoiceTable, 'users.id', 'userId').get();

orderTable.join(userTable, 'status', 'id');   // compile error: status is a string, id a number
```

Join methods, on the model (`orderTable.join(...)`) and on a query that already joins, to chain:

| Method | SQL | Row type |
|---|---|---|
| `join(model, first, operator, second)`<br>`join(model, first, second)` | `INNER JOIN users ON orders.user_id = users.id`: only the rows that match on both sides | `Order & User` |
| `leftJoin(model, first, operator, second)`<br>`leftJoin(model, first, second)` | `LEFT JOIN`: every row of the queried table, with the joined columns or null | `Order & Nullable<User>` |
| `rightJoin(model, first, operator, second)`<br>`rightJoin(model, first, second)` | `RIGHT JOIN`: every row of the joined table, with the queried table's columns or null | `Nullable<Order> & User` |
| `crossJoin(model)` | `CROSS JOIN users`: every row with every joined row; no `ON` | `Order & User` |
| `selectJoinQuery<DatabaseSchema>()`<br>`.innerJoin(key, left, right)`<br>`.leftJoin(key, left, right)` | The earlier form: the joined table by its schema key (`'user'` gives `users`), always `=` | As `join` / `leftJoin` |
| `.update(values)`, after `join` / `crossJoin` | `UPDATE orders SET ... FROM users WHERE orders.user_id = users.id AND ...`: writes the queried table's matching rows; throws after `leftJoin` / `rightJoin` | Returns `Order[]`, the updated rows |

| Argument | What it is |
|---|---|
| `model` | The model to join: an instance (`userTable`) or its class (`UserTable`). Its table name goes in the SQL, its interface types the joined columns. |
| `first` | A column of the rows so far: the queried table, or a table joined before (`'users.id'`). A bare name (`'userId'`) gets the queried table in front: `orders.user_id`. |
| `operator` | `=`, `!=`, `<`, `>`, `<=` or `>=`. Left out, it is `=`. |
| `second` | A column of the joined model, with the same type as `first` (optional and null don't count). A bare name (`'id'`) gets the joined table in front: `users.id`. |

- Columns both tables have (`id`, `createdAt`, `updatedAt`) are ambiguous on a join: write them with their table (`'orders.id'`, `'users.email'`) in `select`, `where`, `whereIn`, `whereNull`, `orderBy`, `latest`, `oldest` and `pluck`. The column is checked and types the value; the table part is not checked, so a misspelt table only fails in the database.
- With `SELECT *`, both tables' columns end up in one flat row; where both have a column, the queried table's value is kept.
- Encrypted columns of the joined table come back encrypted: only the queried table's are decrypted. Use `with()` to load such rows through their own model.

Aliases and aggregates (`'users.email as contact'`, `selectSum()`, `groupBy()`) have their own part: [Aliases](#aliases).

Inserting, updating and deleting. The attributes are typed by the model's interface (`BaseModel<User>`):

- `create()` takes a whole `User`: every attribute the interface requires must be given.
- `update()` takes any of its attributes except the `readonly` ones (`readonly id?`).
- `firstOrCreate()` / `updateOrCreate()` take the attributes to search on, then the rest of a `User`, so the row they may create is complete. The second argument can be left out when the first one already holds every required attribute.

```typescript
// with: interface User { readonly id?: number; firstName: string; lastName: string; email: string; createdAt?: Date }

await userTable.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });   // returns the new row
await userTable.insert([                                                  // several rows, one statement
  { firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' },
  { firstName: 'Linda', lastName: 'Zhone', email: 'linda@zhone.com' },
]);                                                                       // returns the new rows
await userTable.update(1, { firstName: 'Jane' });                        // returns the updated row, or null
await userTable.destroy(1);                                              // or destroy([1, 2, 3]); returns the count

await userTable.firstOrCreate({ email: 'john@doe.com' }, { firstName: 'John', lastName: 'Doe' });
await userTable.updateOrCreate({ email: 'john@doe.com' }, { firstName: 'Jane', lastName: 'Doe' });

await userTable.create({ email: 'john@doe.com' });       // compile error: firstName and lastName are missing
await userTable.update(1, { id: 2 });                     // compile error: id is readonly
```

`updateOrCreate` reads, then writes. When two requests can race, use `upsert()` on a unique column instead.

Inserting and updating from another table, with `insertUsing()` and `join(...).update()`:

```typescript
import { column } from '@blm/lakesorm';

// with: interface Order { readonly id?: number; userId: number; total: number; status: string }
//       interface User  { readonly id?: number; email: string; role: string; credit: number }

const created = await orderTable.insertUsing(
  ['userId', 'total'],                                     // Order columns: userId <- User.id, total <- User.credit
  userTable.select('id', 'credit').where('role', 'vip'),   // any query of this ORM
  { status: 'pending' },                                   // optional: the same value on every row
);
// INSERT INTO orders (user_id, total, status)
//   SELECT source.*, $2 FROM (SELECT id, credit FROM users WHERE role = $1) AS source RETURNING *
// -> the inserted orders

const updated = await orderTable.join(userTable, 'userId', 'id')
  .where('users.role', 'vip')
  .update({ status: 'priority', total: column('users.credit') });
// UPDATE orders SET total = users.credit, status = $2, updated_at = NOW()
//   FROM users WHERE orders.user_id = users.id AND users.role = $1 RETURNING orders.*
// -> the updated orders

await orderTable.join(userTable, 'userId', 'id').update({ email: 'x' });                  // compile error: not a column of orders
await orderTable.join(userTable, 'userId', 'id').update({ total: column('users.email') }); // compile error: a string into a number
await orderTable.insertUsing(['userId', 'total'], userTable.select('id', 'email'));         // compile error: email is a string, total a number
await orderTable.insertUsing(['userId', 'total'], userTable.select('id'));                  // compile error: two columns, one selected
await orderTable.insertUsing(['userId'], userTable.where('role', 'vip'));                   // compile error: no select()
```

- `insertUsing(columns, query, values?)`: `columns` and `values` are typed by the model's interface, without its `readonly` columns, which the database fills. The query must `select()` as many columns as `columns` lists, and each selected column must have the type of the column it goes into, in the same order: `['userId', 'total']` (number, number) takes `select('id', 'credit')` (number, number) from the `User` interface. A wrong count, a wrong type or a query without `select()` doesn't compile.
- `update(values)` on a join sets columns of the queried table (not readonly ones), each to a value of its type or to `column('table.column')` of the query with that type. `column()` takes only a column name, never raw SQL; a bare name is a column of the updated table. Values are sent as parameters, and encrypted columns are encrypted.
- PostgreSQL writes an update through a join as `UPDATE ... FROM`, so `update()` works after `join()` and `crossJoin()`; after `leftJoin()` or `rightJoin()` it throws.
- `updated_at` is set to `NOW()` unless `updatedAt` is given, as `update()` does.
- Both return the written rows of the model's table, like `create()` and `update()`; use `.length` for the count.
- A column copied with `column()` or `insertUsing()` is copied as stored: an encrypted value stays encrypted, so copy it only into a column that is encrypted too.

Eager loading relationships: pass a model's relationship method to `with()` or `withOnly()`. The relation can come from either side of the link:

```typescript
// each order with its user: the relation is declared on the user's side
const order = await orderTable.withOnly(userTable.orders()).where('id', 1).first();
// order.user -> User | undefined

// each user with their orders: the relation is declared on the order's side
const johnWithOrders = await userTable.with(orderTable.user()).where('id', 1).first();
// johnWithOrders.orders -> Order[]

// from the model's own side, it loads as declared
const users = await userTable.with(userTable.orders(), userTable.profile()).execute();
// users[0].orders  -> Order[]
// users[0].profile -> Profile | undefined
```

One related row is attached under the related model's name (`UserTable` -> `user`), several under its table name (`orders`). The `where` applies to the table being queried.

Relations are typed by the two table interfaces: `userTable.orders()` is a `Relation<User, Order>` (declared on `User`, pointing at `Order`), and `orderTable.user()` a `Relation<Order, User>`. `with()` / `withOnly()` only accept a relation in which the queried table's interface is one of the two, so a relation between two other tables does not compile:

```typescript
import type { Relation, RelationOf } from "@blm/lakesorm";

// recommended: both interfaces named, so with() / withOnly() are checked at compile time
user(): Relation<Order, User> {
  return this.belongsTo(UserTable, 'userId');
}

orderTable.with(invoiceTable.user());   // compile error: Relation<Invoice, User> does not involve Order

// also allowed: RelationOf<Order>, "a relation that involves Order"
user(): RelationOf<Order> {
  return this.belongsTo(UserTable, 'userId');
}

invoiceTable.with(orderTable.user());   // compiles, then throws when it runs: the relation doesn't involve Invoice
```

`RelationOf<Order>` names only one side of the relation, so TypeScript no longer knows the other one (`User`). A relation typed that way is accepted by every model's `with()` / `withOnly()`, and a wrong one is only caught when the query runs (`LakesORM: the relation between orders and users does not involve invoices`). Write `Relation<Order, User>`, or leave the return type out to let TypeScript infer it, to keep the check.

Good to know:

- Rows are plain objects, not model instances: update a row with `userTable.update(id, {...})`.
- There is no `fillable` or `guarded`: the model's interface lists its attributes, and `create()` / `update()` set every attribute they are given. Pick the fields from user input yourself before passing them.
- Relationships need the foreign key; it is not guessed from the class name.
- `hidden` is not applied to results yet.
- A column as a value is written `column('users.credit')`: it takes a typed column name, never SQL.

## update() and delete() on model queries

```mermaid
flowchart LR
  A["<b>Model</b><br/><code>orderTable.where(...).update()</code>"]
  B["<b>Query builder</b><br/><code>UpdateBuilder</code>"]
  C["<b>SQL & params</b><br/><code>UPDATE ... RETURNING</code>"]
  D["<b>Database</b><br/><code>pg pool</code>"]
  A --> B --> C --> D
  D -.->|"the updated rows, or the number deleted"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

`update()` and `delete()` work on model queries too, after `where()` or a `join()`:

```typescript
await orderTable.where('status', 'cancelled').update({ status: 'archived' });
// UPDATE orders SET status = $2, updated_at = NOW() WHERE status = $1 RETURNING orders.*

await orderTable.where('status', 'archived').delete();
// DELETE FROM orders WHERE status = $1

await orderTable.join(userTable, 'userId', 'id').whereNotNull('users.deletedAt').delete();
// DELETE FROM orders USING users WHERE orders.user_id = users.id AND users.deleted_at IS NOT NULL
```

- `update()` returns the updated rows, `delete()` the number of rows deleted.
- Without `where()`, they update or delete every row of the table, as the SQL would.
- Through a join they work after `join()` and `crossJoin()`, and throw after `leftJoin()` / `rightJoin()`.

# Builder queries

Builders hold a query until you run it: `build()` returns its SQL and params, `execute()` runs it. `TransactionBuilder` queues operations and runs them with `commit()`.

## Query builders: build() and execute()

```mermaid
flowchart LR
  A["<b>Query builder</b><br/><code>userTable.createQuery()...</code>"]
  B["<b>SQL & params</b><br/><code>build()</code>"]
  C["<b>Database</b><br/><code>execute()</code>"]
  A --> B --> C
  C -.->|"rows typed by the model"| A
  style A fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style B fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style C fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

Every builder has the same two methods: `build()` returns the SQL and its params without running anything (for logs, tests, or `c.query()` in a `TransactionBuilder`), and `execute()` runs it. That covers the write builders below, the schema builders (`createTable()`, `alterTable()`, `dropTable()`), and every query: on a SELECT, `execute()` returns the rows (camelCase, decrypted) and `first()` returns the first one, or null. Values go through encryption like any other write.

`execute()` is typed by the model's interface: `userTable.createQuery()...execute()` is a `Promise<User | null>`, `orderTable.updateQuery()...execute()` a `Promise<Order[]>`. It takes no type argument.

`execute()` belongs to builders only. A `TransactionBuilder` is not one: it runs its operations with `commit()`.

### Select: selectQuery(), selectWithQuery(), selectJoinQuery()

The three SELECT builders of a model: a plain SELECT, one that also loads relations, and one with joins. `execute()` (or `get()`) runs them; `build()` shows the SQL.

```typescript
// selectQuery(): a SELECT on the model's table
const does = await userTable.selectQuery()
  .select('id', 'email')
  .where('lastName', 'Doe')
  .orderBy('createdAt', 'DESC')
  .limit(10)
  .execute();                                   // User[]
// SELECT id, email FROM users WHERE last_name = $1 ORDER BY created_at DESC LIMIT 10
// params: ['Doe']

// selectWithQuery(): a SELECT that also loads a relation, in a second query
const johnWithOrders = await userTable.selectWithQuery()
  .withOnly(userTable.orders())
  .selectAll()
  .where('id', 1)
  .execute();                                   // [{ ...john, orders: Order[] }]
// SELECT * FROM users WHERE id = $1
// SELECT * FROM orders WHERE user_id IN ($1)

// selectJoinQuery(): a SELECT with joins
const paid = await orderTable.selectJoinQuery()
  .join(userTable, 'orders.userId', 'users.id')
  .select('orders.id', 'orders.status', 'users.email')
  .where('orders.status', 'paid')
  .execute();
// SELECT orders.id, orders.status, users.email FROM orders
//   INNER JOIN users ON orders.user_id = users.id WHERE orders.status = $1
```

### Insert

```typescript
const insert = userTable.createQuery()
  .values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' })
  .build();
// insert.sql:    INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *
// insert.params: ['John', 'Doe', 'john@doe.com']

const john = await userTable.createQuery()
  .values({ firstName: 'John', lastName: 'Doe' })
  .set('email', 'john@doe.com')            // one column at a time works too
  .execute();                              // User | null

const orders = await orderTable.insertQuery()
  .values([
    { userId: 1, quantity: 2, price: 10, status: 'pending' },
    { userId: 2, quantity: 1, price: 25, status: 'pending' },
  ])
  .execute();                              // Order[]
// INSERT INTO orders (user_id, quantity, price, status) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8) RETURNING *
```

### Update and delete

`updateQuery()` and `deleteQuery()` take the same conditions as a SELECT: `where(column, value)`, `where(column, operator, value)`, `whereIn()`, `whereNull()` and `whereNotNull()`. `set()` takes one column and its value, or an object of columns.

```typescript
await orderTable.updateQuery().set('status', 'paid').where('id', 3).execute();
// UPDATE orders SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING orders.*

await orderTable.updateQuery()
  .set({ status: 'shipped', price: 12 })
  .where('status', 'paid')
  .whereIn('userId', [1, 2])
  .execute();                              // Order[], the updated rows
// UPDATE orders SET status = $4, price = $5, updated_at = NOW()
//   WHERE status = $1 AND user_id IN ($2, $3) RETURNING orders.*

await orderTable.deleteQuery().where('status', 'cancelled').execute();   // the number deleted
// DELETE FROM orders WHERE status = $1
await orderTable.deleteQuery().where('price', '<', 1).whereNull('userId').execute();
// DELETE FROM orders WHERE price < $1 AND user_id IS NULL
```

An update or a delete without a condition would change every row of the table, so `build()` and `execute()` throw instead. Call `all()` when that is what you mean:

```typescript
await sessionTable.deleteQuery().execute();
// Error: LakesORM: deleteQuery() without where() would change every row of sessions; call all() if that is meant

await sessionTable.deleteQuery().all().execute();
// DELETE FROM sessions
```

An empty `whereIn('id', [])` counts as a condition: it matches no row (`WHERE FALSE`).

### Upsert: upsertQuery()

```typescript
// insert, or update the row that has the same email (needs a UNIQUE constraint on email)
const users = await userTable.upsertQuery()
  .values([{ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' }])
  .conflictOn('email')
  .doUpdateSet('firstName', 'lastName')
  .execute();                              // User[]
// INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3)
//   ON CONFLICT (email) DO UPDATE SET first_name = EXCLUDED.first_name,
//   last_name = EXCLUDED.last_name, updated_at = NOW() RETURNING *
```

Without `doUpdateSet()`, every inserted column but `id` is updated. When nothing is left to update, the statement is `ON CONFLICT (...) DO NOTHING`.

### Insert the rows of another query: insertUsingQuery()

`insertUsingQuery()` is the builder `insertUsing()` runs: `columns()` lists the columns the selected values go into, in order, `from()` takes the query, and `values()` sets the same constants on every row.

```typescript
const created = await orderTable.insertUsingQuery()
  .columns(['userId', 'price'])
  .from(userTable.select('id', 'credit').where('role', 'vip'))
  .values({ status: 'pending' })
  .execute();                              // Order[]
// INSERT INTO orders (user_id, price, status)
//   SELECT source.*, $2 FROM (SELECT id, credit FROM users WHERE role = $1) AS source RETURNING *
```

`insertUsing(columns, query, values)` also checks at compile time that the selected columns have the types of the columns they go into; prefer it in application code.

### Any query

```typescript
// the SELECT, or the UPDATE / DELETE it would send
userTable.where('email', 'john@doe.com').select('id', 'email').build();
// SELECT id, email FROM users WHERE email = $1
await userTable.where('email', 'john@doe.com').select('id', 'email').execute();   // the rows
orderTable.where('status', 'pending').buildUpdate({ status: 'paid' });
// UPDATE orders SET status = $2, updated_at = NOW() WHERE status = $1 RETURNING orders.*
orderTable.where('status', 'cancelled').buildDelete();
// DELETE FROM orders WHERE status = $1
```

| Builder | `execute()` returns |
|---|---|
| `createQuery()` | the new row, or null |
| `insertQuery()`, `updateQuery()`, `upsertQuery()`, `insertUsingQuery()` | the rows written |
| `deleteQuery()` | the number of rows deleted |
| `createTable()`, `alterTable()`, `dropTable()` | null |
| any SELECT query (`where()`, `query()`, `selectQuery()`, `selectWithQuery()`, `selectJoinQuery()`, `join()`...) | the rows, with `execute()` or `get()` (the same); `first()` gives the first one, or null |

- `insertQuery()` and `upsertQuery()` write every column any row sets; a row that leaves one out gets the column's `DEFAULT`. An attribute set to `undefined` is left out.
- In an upsert, give every row the same columns: on conflict, a column a row left out is updated to its default.
- `updateQuery()` and `deleteQuery()` refuse to run without a condition; `all()` allows it.
- `createQuery()` with no values sends `INSERT INTO table DEFAULT VALUES`.

## TransactionBuilder

```mermaid
flowchart LR
  A["<b>Query builder</b><br/><code>createQuery()...build()</code>"]
  B["<b>SQL & params</b><br/><code>c.query(sql, params)</code>"]
  C["<b>TransactionBuilder</b><br/><code>BEGIN ... COMMIT</code>"]
  D["<b>Database</b><br/><code>one connection</code>"]
  A --> B --> C --> D
  D -.->|"success, or the error after ROLLBACK"| A
  style A fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style B fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style C fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

Operations are queued with `addOperation()` and run in one transaction by `commit()`. Each operation receives the transaction's connection `c`; build each query with `.build()` and send it with `c.query(sql, params)`. A full example is in [Some Migration codes](#some-migration-codes-dont-copy-this-code).

```typescript
import { TransactionBuilder } from '@blm/lakesorm';

const tx = new TransactionBuilder();
await tx.begin();

tx.addOperation(async (c) => {
  const q = userTable.createQuery().values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' }).build();
  await c.query(q.sql, q.params);
});

const result = await tx.commit();   // BEGIN, the operations in order, COMMIT
// { success: true, message: 'Transaction completed.' }

// savePoint(): if an operation after it fails, the work before it is still committed
const tx2 = new TransactionBuilder();
await tx2.begin();
tx2.addOperation(async (c) => {
    await c.query('INSERT INTO users (email) VALUES ($1)', ['jane@doe.com']);
  })
  .savePoint()
  .addOperation(async (c) => {
    await c.query('INSERT INTO audit (event) VALUES ($1)', ['signup']);
  });

// build(): prints the SQL commit() would send, line by line, without running anything
await tx2.build();
// BEGIN
// INSERT INTO users (email) VALUES ($1) -- params: ["jane@doe.com"]
// SAVEPOINT lakes_savepoint_1
// INSERT INTO audit (event) VALUES ($1) -- params: ["signup"]
// COMMIT

try {
  await tx2.commit();
} catch (error) {
  // the audit insert failed: ROLLBACK TO SAVEPOINT lakes_savepoint_1, then COMMIT
  // Jane is saved, the error is still thrown
}
```

Inside `addOperation()`, every query goes through `c.query(sql, params)`: the SQL of a query builder's `build()`, or SQL written by hand. Any other query (a model call such as `userTable.create()`, a builder's `execute()` or `get()`, `DB.rawQuery()`, `DB.transaction()`, `DB.beginTransaction()`) would run outside the transaction, so it throws, and `commit()` rolls back.

```typescript
tx.addOperation(async (c) => {
  // allowed: a query builder's SQL from build(), or SQL written by hand, sent with c.query()
  const q = userTable.createQuery()
    .values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' })
    .build();
  await c.query(q.sql, q.params);
  await c.query('INSERT INTO audit (event) VALUES ($1)', ['signup']);

  // refused: these would run outside the transaction, so they throw and commit() rolls back
  await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });
  await orderTable.where('status', 'pending').get();
  await DB.rawQuery('SELECT 1');
});
```

| Method | What it does |
|---|---|
| `begin()` | Starts the transaction. Call it before `addOperation()`, which throws otherwise. The connection is taken from the pool by `commit()`, so a builder that is only `build()` never holds one. |
| `addOperation(fn)` | Queues `async (c) => { ... }`. Returns the builder, so calls can be chained. |
| `savePoint()` | Marks a point between the queued operations (a SAVEPOINT). If an operation after it fails, only what ran after the last point reached is undone; what ran before it is committed. Returns the builder. |
| `build()` | Prints the statements `commit()` would send, one per line from BEGIN to COMMIT, with each statement's params after `-- params:`, without running anything. Returns the same lines as one string. Await it. |
| `commit()` | Sends BEGIN, runs the operations one after another, then COMMIT. If one throws: ROLLBACK (or, after a `savePoint()`, ROLLBACK TO the last point reached and COMMIT), the error is thrown again, and the connection goes back to the pool. |

- Nothing is sent before `commit()`, so one operation cannot use a value returned by another: choose ids up front (`uuidv7()`, see [Generating ids](#generating-ids-uuidv4-and-uuidv7)) when a later row needs them.
- `build()` runs each operation against a stand-in connection that records its queries and returns no rows, so nothing reaches the database and the queue stays ready for `commit()`. An operation that uses a returned row (`rows[0].id`) sees no row there; if it throws, `build()` throws and names the operation.
- After a failure, `commit()` throws even when the work before a savepoint was committed: catch the error to go on with what was saved.
- Rows returned by `c.query()` are raw: snake_case keys, and encrypted columns and ids are not decrypted.
- Only `c.query()` reaches the transaction: other ORM queries inside an operation throw (see above). To use models directly, use `DB.transaction()`.
- `new TransactionBuilder()` takes no arguments: its connection comes from the pool of `DATABASE_URL`, and goes back to it when `commit()` ends.
- What `build()` prints and the commit/rollback messages go to the logger (see [Logging](#logging)).

# DB queries

Queries that start from `DB`: tables without a model (`DB.table()`), SQL written by hand (`DB.rawQuery()`) and transactions (`DB.transaction()`, `DB.beginTransaction()`).

## Queries without a model: DB.table()

```mermaid
flowchart LR
  A["<b>DB.table()</b><br/><code>DB.table('users')</code>"]
  B["<b>Query builder</b><br/><code>QueryBuilder</code>"]
  C["<b>SQL & params</b><br/><code>WHERE ... = $1</code>"]
  D["<b>Database</b><br/><code>pg pool</code>"]
  A --> B --> C --> D
  D -.->|"rows: camelCase keys"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

`DB.table()` queries a table without writing a model class: the interface-only way of [Two ways to use a table](#two-ways-to-use-a-table). It has the same queries as a model (`find`, `where`, `join`, `create`, `insert`, `insertUsing`, `paginate`, ...). Pass the row's interface to type the columns and values; without one, any column name is accepted and rows are `Record<string, any>`.

```typescript
import { DB } from '@blm/lakesorm';
import type { User } from './src/database/lakes/tables/user';

const users = DB.table<User>('users');

const does = await users.where('lastName', 'Doe').orderBy('firstName').execute();
// SELECT * FROM users WHERE last_name = $1 ORDER BY first_name ASC
// params: ['Doe']

const john = await users.find(1);                        // by primary key, or null
await users.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });

// update or delete the rows a query matches
const renamed = await users.whereNull('deletedAt').where('email', 'john@doe.com').update({ lastName: 'Smith' });
// UPDATE users SET last_name = $2 WHERE deleted_at IS NULL AND email = $1 RETURNING users.*
// params: ['john@doe.com', 'Smith']   -> the updated rows

const removed = await DB.table('sessions').where('expiresAt', '<', new Date()).delete();
// DELETE FROM sessions WHERE expires_at < $1   -> the number of rows deleted

// without an interface: any column, rows are Record<string, any>
const errors = await DB.table('logs').where('level', 'error').latest().limit(50).execute();

// a model can join a table it has no model for
await orderTable.join(DB.table<User>('users'), 'userId', 'id').select('orders.id', 'users.email').execute();

users.where('nickname', 'x');           // compile error: not a column of User
users.where('id', 1).update({ id: 2 }); // compile error: id is readonly
```

Options, for what a model class would declare:

| Option | Default | What it does |
|---|---|---|
| `primaryKey` | `'id'` | The column `find()`, `update(id, ...)` and `destroy()` use. |
| `encryptedColumns` | `[]` | Columns stored encrypted, as on a model. |
| `encryptedIds` | `[]` | Id columns stored encrypted (needs `APP_KEY`). |
| `timestamps` | `false` | Whether updates set `updated_at = NOW()`. Off by default, since the table may have no such column; models always set it. |

```typescript
const accounts = DB.table<Account>('accounts', { primaryKey: 'email', timestamps: true });
await accounts.where('id', 1).update({ lastName: 'Smith' });
// UPDATE accounts SET last_name = $2, updated_at = NOW() WHERE id = $1 RETURNING accounts.*
```

## Raw SQL: DB.rawQuery()

```mermaid
flowchart LR
  A["<b>SQL & params</b><br/><code>DB.rawQuery(sql, params)</code>"]
  B["<b>Database</b><br/><code>pg pool</code>"]
  A --> B
  B -.->|"rows: camelCase keys, not decrypted"| A
  style A fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style B fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

SQL written by hand runs with `DB.rawQuery(sql, params?)`, on the same connection as every other query. Use it for what the query builders don't cover: aggregates, window functions, CTEs, views. It returns the rows, with camelCase keys:

```typescript
const totals = await DB.rawQuery<{ userId: number; spent: string }>(
  'SELECT user_id, SUM(price) AS spent FROM orders WHERE status = $1 GROUP BY user_id',
  ['paid'],
);
// -> [{ userId: 1, spent: '300' }, ...]

await DB.rawQuery('REFRESH MATERIALIZED VIEW monthly_totals');   // no rows: []
```

- Put values in `params` and refer to them as `$1`, `$2`, ... in the SQL. Never build the SQL string from values (`` `... WHERE email = '${email}'` ``): a value written into the SQL can change what it does (SQL injection), a parameter cannot.
- The type argument (`<{ userId: number; spent: string }>`) is not checked against the SQL; it only types the result. PostgreSQL returns `SUM`, `COUNT` and `numeric` columns as strings.
- A statement without `RETURNING` (`UPDATE`, `DELETE`, `CREATE ...`) gives `[]`. Encrypted columns come back as stored, since no model says which are encrypted.

### Closing the connections: DB.disconnect()

Every query shares one connection pool per `DATABASE_URL`, which keeps its connections open for the next queries. `DB.disconnect()` closes them and ends the pools, for example at the end of a test suite or before a server shuts down:

```ts
await DB.disconnect();   // ends every pool; a later query opens a new one
```

## Transactions: DB.transaction()

```mermaid
flowchart LR
  A["<b>Your queries</b><br/><code>models, DB.table(), DB.rawQuery()</code>"]
  B["<b>SQL & params</b><br/><code>every query of the callback</code>"]
  C["<b>Transaction</b><br/><code>BEGIN ... COMMIT / ROLLBACK</code>"]
  D["<b>Database</b><br/><code>one connection</code>"]
  A --> B --> C --> D
  D -.->|"what the callback returns"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style C fill:#eef1f5,stroke:#5b6b7c,color:#36434f
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

`DB.transaction(async () => { ... })` runs its callback in one transaction and returns what the callback returns. Every query made inside it, by models, `DB.table()` or `DB.rawQuery()`, however deep the calls go, runs on the transaction's connection. When the callback finishes, the transaction is committed; when it throws, everything is rolled back and the error is thrown again.

```typescript
import { DB } from '@blm/lakesorm';

// a user and their first order: both are saved, or neither
const order = await DB.transaction(async () => {
  const user = await userTable.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });
  return await orderTable.create({ userId: user!.id!, quantity: 2, price: 200, status: 'pending' });
});
// BEGIN
// INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *
// INSERT INTO orders (user_id, quantity, price, status) VALUES ($1, $2, $3, $4) RETURNING *
// COMMIT

// an error undoes everything the callback did
try {
  await DB.transaction(async () => {
    await orderTable.where('status', 'pending').update({ status: 'paid' });
    await DB.rawQuery('UPDATE stats SET paid = paid + 1');
    throw new Error('payment refused');
  });
} catch (error) {
  // ROLLBACK ran: no order is paid and stats are unchanged
}

// a transaction inside another is a savepoint: if it throws, only its own queries are undone
await DB.transaction(async () => {
  await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });

  await DB.transaction(async () => {
    await DB.rawQuery('INSERT INTO audit (event) VALUES ($1)', ['signup']);
  }).catch(() => {});   // the audit row is undone, the user is still saved
});
// BEGIN, INSERT users, SAVEPOINT lakes_savepoint_1, INSERT audit,
// ROLLBACK TO SAVEPOINT lakes_savepoint_1, COMMIT
```

- Await every query inside the callback. A query started there but still running after the callback ends throws (`a query ran after its DB.transaction() ended`) instead of running outside the transaction.
- `Promise.all` inside the callback works: the queries share the transaction's connection and run one after another. Run nested `DB.transaction()` calls one at a time.
- A transaction holds one connection from the pool until it ends, so keep slow work (HTTP calls, file uploads) outside the callback.
- To queue built queries and run them at once, see [TransactionBuilder](#transactionbuilder).

## Transactions by hand: DB.beginTransaction()

When a callback doesn't fit, start and end the transaction yourself:

```typescript
import { DB } from '@blm/lakesorm';

await DB.beginTransaction();
try {
  const user = await userTable.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });
  await orderTable.create({ userId: user!.id!, quantity: 2, price: 200, status: 'pending' });
  await DB.commit();
} catch (error) {
  await DB.rollBack();
  throw error;
}
// BEGIN, INSERT users, INSERT orders, COMMIT (or ROLLBACK)
```

| Call | SQL |
|---|---|
| `DB.beginTransaction()` | BEGIN; inside an open transaction, SAVEPOINT (a nested level) |
| `DB.commit()` | COMMIT, or RELEASE the savepoint of the innermost level |
| `DB.rollBack()` | ROLLBACK, or undo only the innermost level |
| `DB.savePoint()` | SAVEPOINT; returns its name, e.g. 'lakes_savepoint_1' |
| `DB.rollBack(point)` | ROLLBACK TO that savepoint; the transaction stays open |

```typescript
// a savepoint: undo part of the work and keep the rest
await DB.beginTransaction();
await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });

const point = await DB.savePoint();               // SAVEPOINT lakes_savepoint_1
try {
  await DB.rawQuery('INSERT INTO audit (event) VALUES ($1)', ['signup']);
} catch {
  await DB.rollBack(point);                       // ROLLBACK TO SAVEPOINT lakes_savepoint_1
}
await DB.commit();                                // the user is saved either way

// nested: a second beginTransaction() opens a level that the next commit() / rollBack() ends
await DB.beginTransaction();                      // BEGIN
await DB.beginTransaction();                      // SAVEPOINT lakes_savepoint_1
await DB.rawQuery('DELETE FROM sessions');
await DB.rollBack();                              // ROLLBACK TO SAVEPOINT ...: only the delete is undone
await DB.commit();                                // COMMIT
```

- Every query made after `DB.beginTransaction()` by the code that called it (models, `DB.table()`, `DB.rawQuery()`, however deep the calls go) runs in the transaction. Other requests served at the same time are not affected.
- The context is set on the code that called `DB.beginTransaction()`: promises started from there afterwards, such as the other branches of a `Promise.all`, share it. Call `DB.beginTransaction()` in the code path that owns the transaction, not inside one branch of a `Promise.all`; for concurrent work prefer `DB.transaction()`.
- The connection stays out of the pool until the transaction ends: make sure every path reaches `DB.commit()` or `DB.rollBack()` (use `try`/`catch` as above). When that is hard, prefer `DB.transaction()`, which always ends it.
- `DB.commit()`, `DB.rollBack()` and `DB.savePoint()` throw when no transaction is open.
- Inside a `DB.transaction()` callback, `DB.beginTransaction()` opens a level and `DB.savePoint()` works, but `DB.commit()` cannot end the callback's own transaction (it throws): the callback commits when it returns. A `DB.transaction()` after `DB.beginTransaction()` is a savepoint of it.

# Aliases

Give a selected column another name in the rows, and compute counts, sums and averages under a name.

## Aliases in model queries

```mermaid
flowchart LR
  A["<b>Model</b><br/><code>orderTable.select('userId')</code>"]
  B["<b>Query builder</b><br/><code>.selectSum('total', 'revenue')</code>"]
  C["<b>SQL & params</b><br/><code>SUM(total) AS revenue</code>"]
  D["<b>Database</b><br/><code>pg pool</code>"]
  A --> B --> C --> D
  D -.->|"rows with the aliases as keys, typed"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

An alias is the name a selected column gets in the rows. Write it after the column with `as`: `select('users.email as contact')` sends `users.email AS contact`, and each row has a `contact` key. Write the alias in camelCase: it goes into the SQL in snake_case and comes back in camelCase, like any column.

| You write | SQL | Row |
|---|---|---|
| `'users.email as contact'` | `users.email AS contact` | `{ contact: 'john@doe.com' }` |
| `'createdAt as joinedAt'` | `created_at AS joined_at` | `{ joinedAt: Date }` |
| `.selectSum('total', 'revenue')` | `SUM(total) AS revenue` | `{ revenue: 250.5 }` (pg sends `'250.50'`) |

Column aliases. On a model, `select()` takes aliases like it takes columns. On a join, an alias keeps two columns with the same name apart, such as both tables' `id`.

```typescript
// rename a column
const contacts = await userTable.select('id', 'email as contact').get();
// SELECT id, email AS contact FROM users
// rows: [{ id: 1, contact: 'john@doe.com' }]

// on a join: two ids in one row
const rows = await orderTable.join(userTable, 'userId', 'id')
  .select('orders.id', 'users.id as buyerId', 'users.email as contact')
  .get();
// SELECT orders.id, users.id AS buyer_id, users.email AS contact
//   FROM orders INNER JOIN users ON orders.user_id = users.id
// rows: [{ id: 1, buyerId: 7, contact: 'john@doe.com' }]

rows[0].contact;   // string: an alias has the type of the column it reads
```

Aggregates. `selectCount()`, `selectSum()`, `selectAvg()`, `selectMin()` and `selectMax()` add a column computed over the rows, always under an alias. `groupBy()` computes it for each group instead of the whole table, and `orderBy()` can sort on the alias.

```mermaid
flowchart LR
  O["<b>orders</b> WHERE status = 'paid'<br/><code>1 · user 7 · 100.00</code><br/><code>2 · user 9 · 40.00</code><br/><code>3 · user 7 · 120.50</code><br/><code>4 · user 7 · 30.00</code><br/><code>5 · user 9 · 60.00</code>"]
  G["<b>GROUP BY user_id</b><br/><code>COUNT(*), SUM(total)</code>"]
  R7["<code>{ userId: 7, orders: 3, revenue: 250.5 }</code>"]
  R9["<code>{ userId: 9, orders: 2, revenue: 100 }</code>"]
  O --> G
  G --> R7
  G --> R9
  style O fill:#ffffff,stroke:#94a3b8,color:#1f2933
  style G fill:#e0f4f8,stroke:#0891b2,color:#0e5a6e
  style R7 fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
  style R9 fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

```typescript
// each user's paid orders: their number, the total and the last one
const perUser = await orderTable.select('userId')
  .selectCount('orders')
  .selectSum('total', 'revenue')
  .selectMax('createdAt', 'lastOrder')
  .where('status', 'paid')
  .groupBy('userId')
  .orderBy('revenue', 'DESC')
  .get();
// SELECT user_id, COUNT(*) AS orders, SUM(total) AS revenue, MAX(created_at) AS last_order
//   FROM orders WHERE status = $1 GROUP BY user_id ORDER BY revenue DESC
// params: ['paid']
// rows: [{ userId: 7, orders: 3, revenue: 250.5, lastOrder: Date }]

// over the whole table: no groupBy(), one row
const totals = await orderTable.query().selectCount('orders').selectAvg('total', 'averageTotal').first();
// SELECT COUNT(*) AS orders, AVG(total) AS average_total FROM orders LIMIT 1
// { orders: 31, averageTotal: 96.8 }

// a grouped query pages by group: count() gives the number of groups
const byUser = orderTable.select('userId').selectSum('total', 'revenue').groupBy('userId');
const page = await orderTable.paginate(15, 1, byUser);
// SELECT COUNT(*) FROM (SELECT 1 FROM orders GROUP BY user_id) AS lakes_groups

// the same on a table without a model
const levels = await DB.table<{ level: string }>('logs').query()
  .select('level').selectCount('entries').groupBy('level').get();
// [{ level: 'error', entries: 12 }, { level: 'info', entries: 340 }]
```

| Method | SQL | Value in the row |
|---|---|---|
| `select('column as alias')` | `column AS alias` | the column's type |
| `selectCount(alias)`<br>`selectCount(column, alias)` | `COUNT(*) AS alias`<br>`COUNT(column) AS alias` (rows where the column is not null) | `number` |
| `selectSum(column, alias)` | `SUM(column) AS alias` | `number`, or `null` when no row has a value |
| `selectAvg(column, alias)` | `AVG(column) AS alias` | `number`, or `null` when no row has a value |
| `selectMin(column, alias)` | `MIN(column) AS alias` | the column's type, or `null` |
| `selectMax(column, alias)` | `MAX(column) AS alias` | the column's type, or `null` |
| `groupBy(...columns)` | `GROUP BY columns` | one row for each group |

- Typed: the rows' type has the aliases: `rows[0].contact` is a `string`, `rows[0].revenue` a `number | null`. A misspelt column, or `orderBy()` on an alias the query doesn't have, is a compile error.
- Numbers: PostgreSQL sends COUNT, SUM and AVG as text (they can be larger than a JavaScript number); LakesORM turns them into numbers. A sum of `NUMERIC` money beyond about 15 digits loses precision: use `DB.rawQuery()` to keep the text.
- Grouping: with `groupBy()`, select only the grouped columns and aggregates: PostgreSQL refuses other columns.
- Checked: the column and the alias are checked at run time too: letters, digits and `_` only. `*` can't have an alias.
- Encryption: an alias of an encrypted column or id is decrypted like the column. An alias can't be named after an encrypted column, and only `selectCount()` works on an encrypted column: the database only sees its encrypted value.

## Aliases in builder queries

```mermaid
flowchart LR
  A["<b>Query builder</b><br/><code>orderTable.selectQuery()...</code>"]
  B["<b>SQL & params</b><br/><code>build()</code>"]
  C["<b>Database</b><br/><code>execute()</code>"]
  A --> B --> C
  C -.->|"rows with the aliases as keys, typed"| A
  style A fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style B fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style C fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

The builders of `selectQuery()` and `selectJoinQuery()` take the same aliases and aggregates. Build the query once, look at its SQL with `build()`, and run it with `execute()` (or `get()`) when you need the rows.

```typescript
const revenue = orderTable.selectQuery()
  .select('userId')
  .selectSum('total', 'revenue')
  .where('status', 'paid')
  .groupBy('userId');

revenue.build();
// { sql: 'SELECT user_id, SUM(total) AS revenue FROM orders WHERE status = $1 GROUP BY user_id',
//   params: ['paid'] }

const rows = await revenue.execute();
// [{ userId: 7, revenue: 250.5 }, { userId: 9, revenue: 100 }]
```

Join builders. On `selectJoinQuery()`, aliases keep the columns of both tables apart, and the aggregates can group on a column of the joined table.

```typescript
const buyers = orderTable.selectJoinQuery()
  .join(userTable, 'userId', 'id')
  .select('users.email as contact')
  .selectCount('orders')
  .groupBy('users.email');

buyers.build().sql;
// SELECT users.email AS contact, COUNT(*) AS orders
//   FROM orders INNER JOIN users ON orders.user_id = users.id GROUP BY users.email
await buyers.get();   // [{ contact: 'john@doe.com', orders: 3 }]
```

```mermaid
flowchart LR
  Q["<b>Query builder</b><br/><code>.selectSum('total', 'revenue')</code>"]
  E["<b>execute() / get()</b><br/><code>{ userId: 7, revenue: 250.5 }</code><br/>camelCase keys, numbers, decrypted"]
  C["<b>build() → c.query(sql, params)</b><br/><code>{ user_id: 7, revenue: '250.50' }</code><br/>the driver's raw rows"]
  Q --> E
  Q --> C
  style Q fill:#f1ebfb,stroke:#7b4fc4,color:#4b2a85
  style E fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
  style C fill:#fff7ed,stroke:#d97706,color:#7a4a08
```

In a TransactionBuilder. `execute()` reads the rows back for you (camelCase keys, numbers, decrypted values). An operation of a `TransactionBuilder` runs SQL with `c.query(sql, params)` instead, so its rows are the driver's: the alias in snake_case, and COUNT, SUM and AVG as text. Turn them into numbers there if you need them.

```typescript
const tx = new TransactionBuilder();
await tx.begin();

tx.addOperation(async (c) => {
  const { sql, params } = revenue.build();
  const { rows } = await c.query(sql, params);
  // rows: [{ user_id: 7, revenue: '250.50' }]
  const total = rows.reduce((sum, row) => sum + Number(row.revenue), 0);
  await c.query('INSERT INTO reports (revenue) VALUES ($1)', [total]);
});

await tx.commit();
```

- Where they work: `selectQuery()`, `selectJoinQuery()`, `query()` and `DB.table()` queries. The eager-loading builder (`selectWithQuery()`) doesn't take aliases.
- Not available: `HAVING` (a filter on the groups) and expressions such as `price * quantity`: write those with `DB.rawQuery()`.
- `build()` never runs anything: it gives the SQL with the aliases and the params, so you can log it or test it.

# Tools

Encryption of columns and ids, and the UUID generators.

## Encrypted columns

```mermaid
flowchart LR
  A["<b>Model</b><br/><code>create({ telephone })</code>"]
  B["<b>Encrypt</b><br/><code>AES-256 with APP_KEY</code>"]
  C["<b>SQL & params</b><br/><code>encrypted values</code>"]
  D["<b>Database</b><br/><code>stored encrypted</code>"]
  A --> B --> C --> D
  D -.->|"decrypted when read through the model"| A
  style A fill:#e8f0ff,stroke:#3b6fd4,color:#1f3d7a
  style B fill:#fde8ef,stroke:#c43d6b,color:#7d1f42
  style C fill:#fff5dc,stroke:#c98a12,color:#7a5208
  style D fill:#e4f5ec,stroke:#2f9e66,color:#1d6142
```

Columns listed in a model's `encryptedColumns` are stored encrypted. Your code reads and writes plain values: the ORM encrypts on insert and update, and decrypts the rows it returns. Set `APP_KEY` first (see [Key Environment Variables](#key-environment-variables)).

```typescript
// src/database/lakes/tables/user.ts

export interface User {
  readonly id? : number,
  firstName: string,
  telephone: string,   // stored encrypted
}

export class UserTable extends BaseModel<User>{

  protected override encryptedColumns: ColumnNames<User>[] = ['telephone'];

  // ...
}
```

In the migration the column is `TEXT`, since the ciphertext is longer than the value: `.addColumn('telephone', 'TEXT')`.

```typescript
await userTable.create({ firstName: 'John', telephone: '+243 81 000 0000' });
// INSERT INTO users (first_name, telephone) VALUES ($1, $2) RETURNING *   ($2: the ciphertext)

const john = await userTable.where('id', 1).first();   // john.telephone is decrypted
```

What to know:

- Each value is encrypted with AES-256-CBC and a random IV, then signed with HMAC-SHA256, so a value changed in the database is detected instead of read.
- The same value gives a different ciphertext every time, so an encrypted column cannot be searched or ordered: `where('telephone', '+243...')` throws (`... is an encrypted column (random IV): a query can't search or compare it`). Find rows by another column.
- An encrypted column takes a string: a number, a `Date` or an object throws. Convert it first (`String(n)`, `JSON.stringify(v)`).
- `null` and empty strings are stored as they are.
- `DB.table()` takes the same list as an option: `DB.table('contacts', { encryptedColumns: ['phone'] })`.
- `getRows()`, `DB.rawQuery()`, and rows returned by `c.query()` in a `TransactionBuilder` are not decrypted.
- `APP_KEY` is optional for the project, but encrypted columns need it: there is no built-in key, so without `APP_KEY` writing or reading an encrypted column throws a `ConfigurationError`.

## Encrypted ids

A model can ask for its id to be stored encrypted. The database then only ever holds ciphertext, while your code keeps working with the real id. Encrypted ids need `APP_KEY` in `.env` (32 random bytes, base64-encoded): without it they throw a `ConfigurationError`.

List the id in `encryptedIds`, together with any foreign key that points at an encrypted id:

```typescript

// src/database/lakes/tables/user.ts

export interface User {
  readonly id? : string,   // a UUID generated by the ORM
  firstName: string,
}

export class UserTable extends BaseModel<User>{

  protected override encryptedIds: ColumnNames<User>[] = ['id'];

  // ...
}

// src/database/lakes/tables/order.ts

export interface Order {
  readonly id? : string,
  userId: string,
  total: number,
}

export class OrderTable extends BaseModel<Order>{

  // its own id, and the foreign key that points at an encrypted id
  protected override encryptedIds: ColumnNames<Order>[] = ['id', 'userId'];

  // ...
}
```

In the migrations these columns are `TEXT`:

```typescript
.addColumn('id', 'TEXT', { primaryKey: true })
.addColumn('userId', 'TEXT', { foreignKey: {table: 'user', column: 'id'}})
```

Everything else is used as before:

```typescript
// user.id is a UUID generated by the ORM; the database stores it encrypted
const user = await userTable.create({ firstName: 'John' });

await orderTable.create({ userId: user.id, total: 200 });

await userTable.find(user.id);
await orderTable.selectQuery().whereIn('userId', [user.id]).execute();
await userTable.selectWithQuery().withOnly(userTable.Orders()).selectAll().execute();
```

Inside a transaction, where the queries are built with `.build()`, choose the id first so that both rows can use it:

```typescript
const id = crypto.randomUUID();

const insertUser: BuiltQuery = userTable.createQuery().values({ id, firstName: 'John' }).build();
const insertOrder: BuiltQuery = orderTable.createQuery().values({ userId: id, total: 200 }).build();
```

What to know:

- The same id always encrypts to the same value. That is what keeps lookups, joins and foreign keys working. Someone reading the database can see which rows share an id, and how long the id is, but not the id itself. The UUIDs that the ORM generates all have the same length.
- Only `=`, `!=` and `whereIn` work on an encrypted id. `>`, `<` and `LIKE` throw, and ordering by it is meaningless: order by `createdAt`.
- `APP_KEY` cannot be changed afterwards without encrypting every id, and every foreign key that holds one, again.
- It is for new tables. A table that already has rows with numeric ids cannot simply be switched.
- `getRows()`, and rows returned by `c.query()` in a transaction, are not decrypted.
- A join decrypts only the columns that the model starting the query lists in `encryptedIds`. To filter a join by that model's id, name the table: `where('users.id', '=', id)`, since `id` alone is ambiguous. A filter on an encrypted id of the joined table is not encrypted: filter through that table's own model instead.
- Without `select()`, a join returns the starting table's `id`, `created_at` and `updated_at`; the joined table's columns of the same name are not returned. Select explicit columns when you need them.
- Do not list a column in both `encryptedIds` and `encryptedColumns`.

## Generating ids: uuidv4() and uuidv7()

LakesORM exports two id generators, so your code can choose an id before the row is written (for example to use it in several inserts):

```ts
import { uuidv4, uuidv7, uuidv7Date } from '@blm/lakesorm';

uuidv4();   // 'f3ec177a-0c1f-4c2e-8e66-6ae4710fbb5d'  random
uuidv7();   // '01a29fad-6338-76f7-9313-ea898af206f3'  starts with the creation time

const id = uuidv7();
await paymentTable.create({ id, orderId: 3, amount: 400 });   // a model whose id column is UUID
uuidv7Date(id);   // Date the id was made (to the millisecond); throws if id is not a UUIDv7
```

| Function | Returns | Use it for |
|---|---|---|
| `uuidv4()` | a random UUID (RFC 9562 version 4) | ids that must not reveal anything |
| `uuidv7()` | a time-ordered UUID (version 7): 48-bit Unix milliseconds, then random bits | primary keys: new ids sort after older ones, so index inserts stay at the end of the index |
| `uuidv7Date(id)` | the `Date` stored in a UUIDv7 | reading when an id was created |

- Ids made by one process always come out in increasing order, even several in the same millisecond or when the system clock goes back.
- The same functions are on `ToolLakesService`: `tools.uuidv4()`, `tools.uuidv7()`.
- To let PostgreSQL generate the id instead, use `defaultFn: 'gen_random_uuid()'` or `defaultFn: 'uuidv7()'` (PostgreSQL 18+) on a `UUID` column.
- A UUIDv7 shows when the row was created. Use `uuidv4()` where that must stay hidden.

## Errors

Every error LakesORM throws is a `LakesError`. Its message starts with `LakesORM: ` and says what to fix. The original error (from `pg`, the network or the file system) is kept in `error.cause`.

```ts
import { LakesError, QueryError, ConnectionError, ConfigurationError } from '@blm/lakesorm';

try {
  await userTable.create({ email: 'jane@doe.com', firstName: 'Jane', lastName: 'Doe' });
} catch (error) {
  if (error instanceof QueryError && error.code === '23505') {
    // unique violation: the email is taken
    return Response.json({ error: 'email already used' }, { status: 409 });
  }
  if (error instanceof ConnectionError) {
    // PostgreSQL is down or refused the connection
    return Response.json({ error: 'database unavailable' }, { status: 503 });
  }
  throw error;
}
```

| Class | Thrown when | Extra fields |
|---|---|---|
| `LakesError` | base class; also misuse of the API (an update without `where()`, a query outside `tx.addOperation()`, a bad encrypted value...) | `cause` |
| `ConfigurationError` | `DATABASE_URL` or `DB_DRIVER` is not set in `.env`, `DB_DRIVER` is not `pgsql`, `APP_KEY` is missing for encrypted columns or ids, or is not 32 bytes, `CONNECTION_LIMIT` is not a whole number of 1 or more, `CONNECTION_WAIT_TIME` is not `infinite` or a number of seconds above 0 | `cause` |
| `ConnectionError` | PostgreSQL cannot be reached, the user or password is wrong, the database does not exist, no connection came within `CONNECTION_WAIT_TIME` | `code` (`ECONNREFUSED`, `28P01`, `3D000`...) |
| `QueryError` | PostgreSQL rejected a query | `sql`, `code` (SQLSTATE), `detail`, `table`, `column`, `constraint` |

Examples of messages:

```
LakesORM: DATABASE_URL is not set. Add it to the project's .env, for example DATABASE_URL=postgres://user:password@localhost:5432/my_database
LakesORM: could not connect to PostgreSQL at localhost:5432/shop: connect ECONNREFUSED 127.0.0.1:5432. Check DATABASE_URL and that the server is running
LakesORM: query failed: a row with the same value already exists on users (constraint users_email_key): the column must be unique.
LakesORM: query failed: relation "orders" does not exist: create the table first (bun lakes migrate -u).
LakesORM: migration 3_create_orders failed and was rolled back: ...
```

- The query parameters are never put in a message, since they can hold personal data. `error.sql` holds the SQL with its `$1, $2` placeholders. `error.detail` is PostgreSQL's own text and can include values.
- The password in `DATABASE_URL` is never shown: connection messages give only `host:port/database`.
- The CLI (`bun lakes ...`) prints the message, the SQL and the cause, then exits with code 1.

## Logging

LakesORM writes a few messages: what the CLI and migrations are doing, what `tx.build()` prints, and warnings such as "values encrypted with the previous APP_KEY can no longer be read". They go to the console by default. Send them to your own logger, or turn them off:

```ts
import { setLakesLogger, type LakesLogger } from '@blm/lakesorm';

const logger: LakesLogger = {
  info: (message) => appLog.info(message),
  warn: (message, detail) => appLog.warn(message, detail),
  error: (message, detail) => appLog.error(message, detail),
};
setLakesLogger(logger);

setLakesLogger(null);   // silent, for example in tests
```

Errors are not logged: they are thrown (see [Errors](#errors)).
