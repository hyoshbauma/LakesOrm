# Lakes ORM

LakesORM (`lakesorm`) is a TypeScript ORM for PostgreSQL and SQLite, built for Bun. It is in active development (see `version` in package.json).

This README is the short guide. **Every feature in detail, with diagrams, is in [docs/lakesorm-examples.pdf](docs/lakesorm-examples.pdf).**

**Contents**

- [Install](#install)
- [Setup](#setup): [`.env`](#env), [the CLI](#the-cli), [SSL/TLS](#ssltls), [database configuration](#database-configuration), [SQLite](#sqlite), [checking the databases](#checking-the-databases)
- [Tables and migrations](#tables-and-migrations): [seeds](#seeds), [seeds of existing tables](#seeds-of-existing-tables), [importing an existing database](#importing-an-existing-database), [column types](#column-types)
- [Model queries](#model-queries): [models](#models-dependency-injection-and-lakespool), [read](#read), [write](#write), [joins](#joins), [relations](#relations), [aliases and aggregates](#aliases-and-aggregates), [hidden columns](#hidden-columns)
- [Query builders](#query-builders): [`build()` and `execute()`](#build-and-execute), [`TransactionBuilder`](#transactionbuilder)
- [DB](#db): [`DB.table()`](#dbtable), [`DB.rawQuery()`](#dbrawquery), [transactions](#transactions), [row locks](#row-locks)
- [Tools](#tools): [encryption](#encrypted-columns-and-ids), [hashing passwords](#hashing-passwords), [UUIDs](#uuids), [errors](#errors), [logging](#logging)

| Layer | Technology |
|---|---|
| Runtime | Bun (the ORM uses Bun's file APIs); npm 11 to publish |
| Database | PostgreSQL (18 or later for generated columns), or SQLite (the one Bun ships) |
| Driver | `pg`, bundled in the package; `bun:sqlite`, built into Bun |

---

## Install

The package is published to a private npm registry (here Verdaccio, `http://localhost:4873`).

```bash
# in this repository
bun install
bun run build
npm publish                      # after bumping "version" in package.json

# a local registry, if you have none
npm install -g verdaccio && verdaccio
npm config set registry http://localhost:4873/
npm adduser --registry http://localhost:4873/

# in your project
bun add lakesorm
```

Models use decorators, so your project's `tsconfig.json` needs:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

## Setup

### .env

```bash
DATABASE_URL="postgres://postgres:secret@127.0.0.1:5432/my_app"   # required, unless database-config.ts sets writes
DB_DRIVER=pgsql                                                   # required: pgsql (PostgreSQL) or sqlite (see SQLite); mysql is not supported yet
APP_KEY=                                                          # optional: only for encrypted columns or ids
CONNECTION_LIMIT=15                                               # optional: connections per pool, 15 by default
CONNECTION_WAIT_TIME=30                                           # optional: seconds, or infinite (the default)
SSL_MODE=true                                                     # optional: true (SSL/TLS, certificate verified) or false; not set: no SSL
SSL_PATH=./certs/ca.pem                                           # optional: CA certificate (.pem or .crt) to verify the server with
LAKES_ENV=production                                               # optional: in production, only the seeds marked production = true run
```

`SSL_MODE` and `SSL_PATH` are explained in [SSL/TLS](#ssltls). A missing required variable is a `ConfigurationError` at the first query that needs it. Full reference: [.env.example](.env.example).

### The CLI

Create `src/database/lakes/ctl.ts`:

```typescript
import { LakesCtlService, LakesServiceProvider, lakesOrmCtl } from 'lakesorm';

const lakesCtl: LakesCtlService = new LakesServiceProvider().getLakesCtlOf();
lakesOrmCtl(lakesCtl);
```

Add the script to `package.json`:

```json
"scripts": { "lakes": "bun run ./src/database/lakes/ctl.ts" }
```

Run it from the project root:

```bash
bun run lakes --help
bun run lakes table -c User          # model, interface and migration of a table (-d deletes the files)
bun run lakes table -c -s User       # the same, plus a seed (user) that imports UserTable and inserts into it
bun run lakes table -a User          # a new migration that changes the table with alterTable()
bun run lakes table -d -a User       # delete only the alter migrations of the table (the model and create migration stay)
bun run lakes migrate -i             # set up the migration system (once)
bun run lakes migrate -u             # run the pending migrations (-d rolls back, -s shows the status)
bun run lakes seed -c roles          # a seed file: rows to put in the database (see Seeds)
bun run lakes seed -r                # run the seeds not run yet (-s shows the status, -d deletes a file)
bun run lakes seed -e                # a seed per table with the rows it has now (users-data, ...)
bun run lakes key -g                 # write APP_KEY in .env (--force replaces one; -s only prints a key)
bun run lakes database -c            # write database-config.ts (see below)
bun run lakes database -c -u         # ... with each database given by URL
bun run lakes database -c --force    # ... replacing the file that is there
bun run lakes database -c -r         # remove the read replicas from database-config.ts and .env
bun run lakes database -c -s         # ... for SQLite: one file, DATABASE_URL=./database.db (see SQLite)
bun run lakes database -i            # models and migrations of the tables already in the database (see below)
bun run lakes database -i -t users,orders   # ... only these tables
bun run lakes database -k            # check the settings and connect to every database (see below)
```

### SSL/TLS

Two settings, in `.env` or in `database-config.ts` (`sslMode`, `sslPath`, which come first), decide how every pool connects. They apply to the write databases and the replicas alike, and to `lakes database -k`.

| Setting | Values | Effect |
|---|---|---|
| `SSL_MODE` | `true`, `false` (any case) | `true`: connections use SSL/TLS, and the server's certificate must be signed by a known authority (the system's CAs) or by `SSL_PATH`. `false`: no SSL. Not set: no SSL, unless `SSL_PATH` is set. |
| `SSL_PATH` | path to a `.pem` or `.crt` file | The CA certificate the server's certificate is checked against, in PEM (one or several certificates) or binary DER (turned into PEM). A relative path starts from the project's folder. Setting it turns SSL on. |

```bash
# a server whose certificate is signed by a known authority
SSL_MODE=true

# a cloud provider's CA bundle, or the CA of a self-signed certificate
SSL_MODE=true
SSL_PATH=./certs/ca.crt
```

How LakesPool turns them into the driver's `ssl` option, each time it opens a pool:

```mermaid
flowchart TD
  open["LakesPool.open(url)"] --> url{"sslmode=... in the URL?"}
  url -->|yes| fromUrl["the URL decides:<br/>it comes before both settings"]
  url -->|no| path{"SSL_PATH set?"}
  path -->|yes| off{"SSL_MODE=false?"}
  off -->|yes| err1["❌ ConfigurationError<br/>SSL_PATH is set but SSL_MODE is false"]
  off -->|"no (true or not set)"| file{"the file:<br/>.pem or .crt, readable,<br/>holds a certificate?"}
  file -->|no| err2["❌ ConfigurationError<br/>naming the file"]
  file -->|"PEM: as is<br/>DER: turned into PEM"| ca["✅ ssl: { ca }<br/>verified with your CA"]
  path -->|no| mode{"SSL_MODE"}
  mode -->|true| on["✅ ssl: true<br/>verified with the system's CAs"]
  mode -->|false| none1["ssl: false<br/>no SSL"]
  mode -->|not set| none2["no ssl option<br/>the driver's default: no SSL"]
  mode -->|anything else| err3["❌ ConfigurationError<br/>SSL_MODE must be true or false"]
```

What happens when a connection opens with SSL on: the certificate is checked before the user name and password are sent.

```mermaid
sequenceDiagram
  participant App as Your code / LakesPool
  participant PG as pg (TLS)
  participant DB as PostgreSQL server
  App->>PG: first query: pool opened with the ssl option
  PG->>DB: SSLRequest
  DB-->>PG: S (SSL accepted), or N (no SSL)
  DB-->>PG: the server's certificate
  Note over PG: signed by the CA (SSL_PATH, or the system's CAs)?<br/>made for this host name? valid today?
  alt certificate accepted
    PG->>DB: user name, password, queries (encrypted)
    DB-->>PG: rows (encrypted)
    PG-->>App: rows
  else certificate refused, or N
    PG-->>App: ConnectionError that says what to fix (nothing else is sent)
  end
```

| What goes wrong | Error |
|---|---|
| `SSL_MODE` is not `true`/`false`; `SSL_PATH` with `SSL_MODE=false`; `SSL_PATH` not `.pem`/`.crt`, unreadable, or holding no certificate | `ConfigurationError`, when the pool opens (at the first query) |
| The certificate isn't signed by a CA the pool trusts (a self-signed certificate, a private CA) | `ConnectionError`: set `SSL_PATH` to the CA certificate that signed it |
| The certificate is for another host name | `ConnectionError`: connect with a host name the certificate names |
| The certificate has expired, or isn't valid yet | `ConnectionError`: the server needs a new certificate |
| The server doesn't accept SSL | `ConnectionError`: turn SSL on in PostgreSQL, or set `SSL_MODE=false` |
| The server only accepts SSL (`pg_hba.conf`: `no encryption`) | `ConnectionError`: set `SSL_MODE=true` |

`bun run lakes database -k` shows both settings, reads the certificate file, and connects to every database with them, so a wrong certificate shows up before the application starts.

### Database configuration

`bun run lakes database --config` writes `src/database/lakes/database-config.ts` and adds the variables it reads to `.env`. It never changes a variable that is already set and never prints a value.

```typescript
import { defineDatabaseConfig } from "lakesorm";

export default defineDatabaseConfig({
  driver: process.env.DB_DRIVER,
  appKey: process.env.APP_KEY,
  connectionLimit: process.env.CONNECTION_LIMIT,
  connectionWaitTime: process.env.CONNECTION_WAIT_TIME,
  sslMode: process.env.SSL_MODE,
  sslPath: process.env.SSL_PATH,
  writes: [                          // required: the write database (the next ones are failovers)
    { host: process.env.DB_HOST, port: process.env.DB_PORT, username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE },
  ],
  replicas: [                        // optional: left out while their variables are empty
    { host: process.env.DB_READ_HOST, port: process.env.DB_READ_PORT, username: process.env.DB_READ_USERNAME,
      password: process.env.DB_READ_PASSWORD, database: process.env.DB_READ_DATABASE },
  ],
  sticky: true,
  stickySeconds: 10,
});
```

- **Writes** (inserts, updates, deletes, `DB.rawQuery()`, transactions, migrations) go to the first write database that can be reached.
- **Reads** (`get()`, `first()`, `count()`, `paginate()`...) go to each replica in turn (round-robin), skipping a busy one: its connections in use plus the queries queued for one reach 60% of its connections (9 of 15). When every replica is busy, reads go to the write database, within the limit below. The standby write databases take no reads.
- **The write database keeps its connections for writes.** Reads never use more than half of its pool (`CONNECTION_LIMIT` 15: 7 reads at once, the other 8 kept for writes); this covers reads that overflow from the replicas, sticky reads, `usePrimary()`, and every read when there is no replica (then at least 1). A read over that limit waits for a read slot (up to `CONNECTION_WAIT_TIME`, then a `ConnectionError`); writes never wait behind reads.
- **Sticky reads** are automatic: for `stickySeconds` after a write (10 by default), reads go to the write database, so they see it. `sticky: false` turns this off; `.usePrimary()` sends one read to the write database.
- `--remove-replicas` (`-r`) sets `replicas: []` in the file (the rest is kept) and removes the replica variables from `.env`. Restart the application after a change.

### SQLite

LakesORM also runs on SQLite, through Bun's built-in `bun:sqlite` (nothing to install). The same models, builders, transactions and migrations work; LakesORM writes SQLite's SQL itself.

```bash
DB_DRIVER=sqlite
DATABASE_URL=./src/database/data/database.sqlite          # the file: relative to the project's folder, or absolute; :memory: for tests
CONNECTION_WAIT_TIME=5                                    # optional: seconds a write waits for a running transaction (5 by default)
```

`bun run lakes database -c --sqlite` (`-s`; also when `.env` already has `DB_DRIVER=sqlite` or a `DATABASE_URL` that is a `.db`/`.sqlite` file) writes a `database-config.ts` with one database, `writes: [{ url: process.env.DATABASE_URL }]`, adds `DB_DRIVER=sqlite` and `DATABASE_URL=./src/database/data/database.sqlite` to `.env` (a `DATABASE_URL` already set is kept; a URL such as `postgres://...` is a warning) and makes the file's folder. The first migration makes the file. In `database-config.ts`, `writes: [{ file: './data/app.db' }]` works too.

- **`DATABASE_URL` is the file's path**, never a URL: `./database.db`, `/var/data/app.db` or `:memory:`. A `sqlite:` prefix is a `ConfigurationError` that gives the path to write, and a `.db`/`.sqlite` file with `DB_DRIVER=pgsql` is one too.
- **Row locks:** `lockForUpdate()`/`sharedLock()` add nothing on SQLite, where a transaction already holds the whole database for writing; see [row locks](#row-locks).
- **One writer at a time.** SQLite takes one write at a time. A transaction holds the database from its `BEGIN` to its `COMMIT` or `ROLLBACK`; a write made elsewhere meanwhile (another request) waits for it, up to `CONNECTION_WAIT_TIME`, then fails with a `ConnectionError`. It never runs inside the other transaction. Reads go on during a transaction and see only committed rows. Keep transactions short.
- **Each transaction runs on a connection of its own**, kept open for the next one (up to `CONNECTION_LIMIT` idle ones). Foreign keys are enforced, and the file is in WAL mode.
- **Values come back as with PostgreSQL**, by the type the column was created with: `BOOLEAN` as `true`/`false`, `DATE` and `TIMESTAMP` as `Date`, `JSON`/`JSONB` parsed. Dates are stored as ISO 8601 text in UTC. `BIGINT` and `NUMERIC` come back as numbers (pg gives strings). Computed values (`MAX(created_at)`) come back as SQLite stores them.
- **Column types:** `SERIAL` columns become SQLite's numbered `INTEGER` ids; other types keep their names. `ILIKE` works as `LIKE`, which ignores case for ASCII letters only. `whereJsonEquals()` works; `whereJsonContains()` (`@>`) doesn't exist in SQLite and is a `LakesError`, and so are `INTERVAL`, `MONEY`, `INET`, `CIDR`, `MACADDR`, `XML`, `TSVECTOR`, `uuidv7()` / `gen_random_uuid()` defaults (give ids from the application: [`uuidv7()`](#uuids)) and adding a primary key with `alterTable()`. `alterTable()` can't add a column that is `UNIQUE` (add it, then a unique index), has an expression default such as `NOW()` (give a constant default, then fill it with `update()`), or is `NOT NULL` without a default: each is a `LakesError` that says so, as SQLite refuses them.
- **Rows with different columns:** SQLite has no `DEFAULT` in `VALUES`, so an `insert()` whose rows set different columns sends one INSERT per run of rows with the same columns, in their order and in one transaction (the defaults still apply); an `upsertQuery()` needs the same columns in every row ([build() and execute()](#build-and-execute)).
- **Not on SQLite:** read replicas, more than one write database, `SSL_MODE`/`SSL_PATH` (a `ConfigurationError`), and `database -i` (importing reads PostgreSQL's catalog). A `:memory:` database is one connection: everything waits while a transaction runs, and each process starts with an empty database.

### Checking the databases

`bun run lakes database -k` (`--check`) checks what the project gives LakesORM and connects once to every database, then prints one line per item. Every step goes through `LakesPool`, as the application's queries do: the settings are the ones it reads, and each connection is made by a pool opened with `LakesPool.open()` (same `CONNECTION_LIMIT`, keep-alive and URL check), which waits at most 5 seconds (less if `CONNECTION_WAIT_TIME` is shorter) and is ended after. It writes nothing and never prints a password.

```mermaid
flowchart LR
  cli["bun run lakes database -k"] --> s1
  subgraph check["LakesPoolCheckCtl (every step through LakesPool)"]
    direction TB
    s1["1. Settings<br/>databaseConfig() · driver() · size()<br/>waitTime() · sslMode() · sslPath() · appKey()"] --> s2["2. Databases<br/>databaseEntries() · isUnset() · toUrl()"]
    s2 --> s3["3. Connect<br/>LakesPool.open(url, { waitTime })<br/>connectClient() · SELECT · end()"]
  end
  s3 --> w[("Write database<br/>writes[0]")]
  s3 --> sb[("Standby<br/>writes[1]")]
  s3 --> r[("Read replica<br/>replicas[0]")]
  s3 --> report["Report: ✅ SUCCESS / ⚠️ WARN / ❌ FAIL<br/>exit code 1 on a FAIL"]
```

```
✅ SUCCESS  ./src/database/lakes/database-config.ts: loaded: 1 write database(s), 2 replica(s) listed
✅ SUCCESS  DB_DRIVER: pgsql
✅ SUCCESS  CONNECTION_LIMIT: 15 connections per pool
✅ SUCCESS  CONNECTION_WAIT_TIME: a query waits for a connection without a limit
✅ SUCCESS  SSL_MODE: on: connections use SSL/TLS, the certificate is verified
✅ SUCCESS  SSL_PATH: the server's certificate is verified with /app/certs/ca.pem
⚠️ WARN   APP_KEY: not set: only needed for encrypted columns and ids (bun run lakes key -g writes one)
✅ SUCCESS  sticky reads: on: reads within 10 s of a write go to the write database
✅ SUCCESS  write database 1 (db.example.com:5432/shop): connected as app to shop, PostgreSQL 17.2, 12 ms; takes the writes
❌ FAIL   replica 1 (replica-1.example.com:5432/shop): could not connect to PostgreSQL at replica-1.example.com:5432/shop: the user name or password is wrong
⚠️ WARN   replica 2: not set (the variables it reads are empty): left out, reads go to the other databases

✅ 6 success, ⚠️  2 warning(s), ❌ 1 problem(s)
```

- **Settings:** `database-config.ts` (or `DATABASE_URL` without it), `DB_DRIVER`, `CONNECTION_LIMIT`, `CONNECTION_WAIT_TIME`, `SSL_MODE`, `SSL_PATH` (when set: the file is read), `APP_KEY` (not set is only a warning), and `stickySeconds`.
- **Every database in `writes` and `replicas`:** set in part, a bad port or URL, unreachable (no answer within 5 s, refused), wrong user name or password, missing database.
- **Each database's role:** a write database that is read-only (a standby in recovery) fails. A replica that accepts writes, two entries for the same database, and a server whose `max_connections` is below `CONNECTION_LIMIT` are warnings.
- With any `❌ FAIL` line, the command exits with code 1, so it can run in a deploy script.
- **SQLite:** the file is opened read-only, so the check never makes or changes it. It reports SQLite's version and the file's journal mode; a file that isn't there yet is fine (the first migration makes it). It fails on a folder that doesn't exist, a file or folder that can't be written, a file that isn't a SQLite database, `SSL_MODE`/`SSL_PATH`, replicas and more than one write database; a `:memory:` database is a warning.

## Tables and migrations

`bun run lakes table -c User` writes the model and its interface in `src/database/lakes/tables/user.ts` (table `users`) and a migration. Names follow the naming strategy: the table's key is camelCase, its files kebab-case and its SQL table snake_case and plural, so `table -c OrderItem` (or `orderItem`, `order_item`, `OrderItems`) writes `tables/order-item.ts` with `OrderItemTable` for the table `order_items`, and the migration `<timestamp>_create_order-item.ts`. The key is always singular: a name given in the plural loses its ending (`OrderItems` → `orderItem`, `Categories` → `category`), so the table never gets a second `s`. The plural follows English: an `s` where it goes (`users`, `keys`), `es` after s, x, z, ch and sh (`statuses`, `addresses`, `boxes`, `branches`), `ies` after a consonant and y (`categories`). Irregular plurals aren't known: `Person` gives `persons`; set the model's `tableName` by hand for another name. Add your columns to both:

`bun run lakes table -c -s User` (`--create --seed`) also writes a seed named after the table, `src/database/lakes/seed/<timestamp>_user.ts`, that imports `UserTable` and inserts into it ([seeds](#seeds)); `table -c -s OrderItem` gives the seed `order-item`. The name comes after `-s`: `table -c User -s` is refused. A seed of that name already there stops the command before any file is written; `table -d` deletes the table files only, so delete the seed with `seed -d user`.

The CLI keeps no list of tables: like the seeds, the tables are read from their files. A table is its model file `tables/<name>.ts` (whose class extends `BaseModel<Interface>`), with its `<timestamp>_create_<name>.ts` migration and its `<timestamp>_alter_<name>.ts` ones; `schema.ts` (`DatabaseSchema`) lists the model files. So `table -c` refuses a name whose model or create migration is already there (nothing is written twice), `table -a` needs the model file, `table -d` deletes whatever files of the table are there, and every new migration takes a time no migration file has.

```typescript
// src/database/lakes/tables/user.ts
import { BaseModel, Injectable, Singleton, type Relation } from "lakesorm";
import { OrderTable, type Order } from "./order";

export interface User {
  readonly id?: number;
  firstName: string;
  email: string;
  createdAt?: Date;
  updatedAt?: Date;
}

@Singleton
@Injectable()
export class UserTable extends BaseModel<User> {
  protected override tableName = 'users';
  constructor() { super('users'); }

  orders(): Relation<User, Order> {
    return this.hasMany(OrderTable, 'userId');      // also hasOne() and belongsTo()
  }
}
```

```typescript
// src/database/lakes/migration/2026_09_30_121851_create_user.ts
public async up(): Promise<User | null> {
  return new UserTable().createTable<DatabaseSchema>()
    .addColumn('id', 'SERIAL', { primaryKey: true })
    .addColumn('firstName', 'TEXT')
    .addColumn('email', 'VARCHAR(255)', { unique: true, nullable: false })
    .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
    .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
    .execute();
}
```

A foreign key names its table by its key, as `table -c` made it (`product` → `REFERENCES products`, `orderItem` → `REFERENCES order_items`). Generated migrations import your `DatabaseSchema` from `src/database/lakes/interfaces/schema.ts` and pass it to `createTable<DatabaseSchema>()` / `alterTable<DatabaseSchema>()`, so a table that is not in it is a TypeScript error, as a column that is not in the table's interface is:

```typescript
import type { DatabaseSchema } from "../interfaces/schema";

return new CommandeTable().alterTable<DatabaseSchema>()
  .addColumn('productId', 'INT', { foreignKey: { table: 'product', column: 'id', onDelete: 'CASCADE' } })
  .execute();
// table: 'produit' → Type '"produit"' is not assignable to type '"product" | "commande"'
```

`primaryKey: true` is for a single column. A primary key made of several columns (a composite key) is declared with `addPrimaryKeys()`, in `createTable()` and in `alterTable()`; `primaryKey: true` on several columns, or together with `addPrimaryKeys()`, is an error:

```typescript
return new OrderItemTable().createTable<DatabaseSchema>()
  .addColumn('orderId', 'INT')
  .addColumn('productId', 'INT')
  .addColumn('quantity', 'INT', { nullable: false })
  .addPrimaryKeys('orderId', 'productId')   // PRIMARY KEY ("order_id", "product_id")
  .execute();
```

Later changes go in a new migration: `bun run lakes table -a User` writes `<timestamp>_alter_user.ts`, with its own `name` and a later `timestamp`, for a table made with `table -c`. Fill in its `up()` and `down()` with `alterTable().addColumn(...)` or `.dropColumn(...)`, and add the new columns to the interface; `table -d User` deletes these files too, and `table -d -a User` deletes only them (the model and its create migration stay). Both delete files only: roll the migrations back first if they ran. Each migration runs in its own transaction.

```typescript
public async up(): Promise<User | null> {
  return new UserTable().alterTable<DatabaseSchema>()
    .addColumn('status', 'VARCHAR(50)', { nullable: true })
    .execute();
}

public async down(): Promise<User | null> {
  return new UserTable().alterTable<DatabaseSchema>().dropColumn('status').execute();
}
```

### Seeds

A seed puts rows in the database: the data every environment needs (roles, countries, plans), or sample data for development, tests and previews. Each seed is a file in `src/database/lakes/seed/`, run once by `seed -r` and recorded in the `schema_seeds` table, like migrations in `schema_migrations`. Write a seed with `seed -c`, or make seeds of the rows your tables already hold with `seed -e` ([below](#seeds-of-existing-tables)).

```bash
bun run lakes seed -c roles                # src/database/lakes/seed/<timestamp>_roles.ts
bun run lakes seed -c items -t orderItem   # ... whose run() inserts with the OrderItem model
bun run lakes table -c -s OrderItem        # a new table and its seed at once: order-item, inserting with OrderItemTable
bun run lakes seed -r                      # run the seeds not run yet, oldest first
bun run lakes seed -r roles                # only that one
bun run lakes seed -r --again              # run every seed again, those already run too (-r roles --again: that one)
bun run lakes seed -s                      # run, pending, changed since it ran, file gone
bun run lakes seed -d roles                # delete the file (the rows it wrote stay)
bun run lakes seed -e                      # a seed per table with the rows it has now (see below)
bun run lakes seed -e users,orders -l 100  # only those tables, at most 100 rows each
```

`seed -c <name> -t <table>` writes a seed for a table that already exists; `table -c -s <name>` makes a new table and its seed together. Fill in `run()` with the models (encrypted columns, ids and timestamps are handled as in the app), `DB.table()`, or `ctx.query(sql, params)`:

```typescript
// src/database/lakes/seed/2026_12_31_101500_roles.ts
import { AbstractSeed, LakesCrypto } from "lakesorm";
import { RoleTable } from "../tables/role";
import { UserTable } from "../tables/user";

export class Seed extends AbstractSeed {

  protected override name = 'roles';

  protected override timestamp = 20261231101500;

  // true: it also runs where LAKES_ENV=production (data every environment needs); false: sample data, skipped there
  public override production = true;

  public async run(): Promise<void> {
    await new RoleTable().insert([{ name: 'admin' }, { name: 'member' }]);
    await new UserTable().insert([{ email: 'admin@example.com', password: await LakesCrypto.hash('change-me') }]);
  }
}
```

- **Once each.** A seed that ran is skipped by the next `seed -r`, so running it again after adding seeds only runs the new ones. `--again` runs seeds that already ran (for a database that was emptied). A seed whose file changed since it ran is not run again on its own: `seed -r` and `seed -s` say so.
- **One transaction per seed.** Everything `run()` writes is in its transaction: a seed that throws is rolled back, not recorded, and stops the run (the seeds before it stay). The error names the seed, never the values.
- **Order.** Seeds run in the order of their `timestamp` (the time `seed -c` wrote in the file and its name).
- **Migrations first.** `seed -r` refuses to run while a migration is pending: `bun run lakes migrate -u` first.
- **Production.** Where `LAKES_ENV=production`, only the seeds with `production = true` run; the others are skipped (`SKIP sample (not for production)`) and not recorded, so they run in another environment.
- **Many rows.** `await this.insertInChunks(new UserTable(), rows)` inserts them 500 at a time (fewer when rows have many columns), under the limit of placeholders of one query (65,535 in PostgreSQL, 32,766 in SQLite); every chunk is in the seed's transaction. It cuts the rows as the insert builder's `insertInChunks()` does (`userTable.insertQuery().values(rows).insertInChunks().execute()` works in a seed too; see [build() and execute()](#build-and-execute)).
- **One run at a time.** Seeds take the migrations' lock: a seed run and a migration run never overlap. Each seed (and each migration) renews it, so a long run keeps it; a lock left by a crashed run expires after 10 minutes.
- A new seed's `run()` inserts nothing until it is filled in: run untouched, it fails (`insertQuery() needs at least one row`) and is rolled back.

#### Seeds of existing tables

`bun run lakes seed -e` (`--export`) writes one seed per table, `<table>-data`, holding the rows the table has now: every table of the database (not LakesORM's own), or only those named (`-e users,orders`, SQL names or keys), at most `--limit` rows each (`-l 100`). Use it to turn the data of a development database into seeds for tests, previews or another machine.

```
$ bun run lakes seed -e
 - seed users-data created: ./src/database/lakes/seed/2026_12_31_154112_users-data.ts (2 rows)
 - seed posts-data created: ./src/database/lakes/seed/2026_12_31_154113_posts-data.ts (2 rows)

2 seeds written, run in this order by bun lakes seed -r:
  users-data (2 rows)
  posts-data (2 rows)
No rows, no seed: tags
Encrypted columns stay encrypted in the files: running them needs the same APP_KEY.
```

```typescript
// src/database/lakes/seed/2026_12_31_154112_users-data.ts
import { AbstractSeed, DB } from "lakesorm";

export class Seed extends AbstractSeed {
  protected override name = 'users-data';
  protected override timestamp = 20261231154112;
  public override production = false;

  public async run(): Promise<void> {
    const rows: Record<string, unknown>[] = [
      { id: 1, email: "ann@example.com", secret: "v1:...", born: "1990-05-17", created_at: new Date("2026-12-30T08:15:00.000Z") },
      { id: 2, email: "bob@example.com", secret: null, born: null, created_at: new Date("2026-12-31T09:00:00.000Z") },
    ];
    await this.insertInChunks(DB.table('users'), rows);
    // the next id the app inserts comes after these (PostgreSQL's sequence; nothing to do on SQLite)
    await this.syncIds('users');
  }
}
```

- **Order.** The files' times put a table after the tables its foreign keys point at, so `seed -r` inserts the parents first. A foreign key to its own table (`categories.parent_id`), or one of a cycle between tables, is inserted as null and set with an UPDATE once the rows it points at are in (in the same seed, or in the later seed of the cycle); this needs a primary key of one column, else a warning says a row may come before the row it points at.
- **As stored.** An encrypted column stays encrypted (no plain text in the file; running the seed needs the same `APP_KEY`), a hashed password stays the hash, hidden columns are included. `DB.table()` inserts the rows without a model, so nothing is encrypted twice and `created_at`/`updated_at` keep their values.
- **Ids kept.** Rows keep their ids, so foreign keys between the seeds still match. With an integer primary key the seed calls `this.syncIds(table)` (`syncIds(table, column)` for another key name), which moves PostgreSQL's id sequence past the largest id (SQLite needs nothing); you can call it in your own seeds too.
- **Columns left out**, named in the file's comment: generated columns (the database computes them), PostgreSQL's `GENERATED ALWAYS AS IDENTITY` columns (they take no value: the rows get new ones, with a warning, since rows pointing at them won't match), and names that aren't snake_case (with a warning).
- **`--limit`** keeps the first rows of each table (by primary key), plus the rows they point at in the other tables exported, so every foreign key of the seeds finds its row.
- **Values.** A `DATE` as its day (`"1990-05-17"`, the same in any time zone), other dates as `new Date("...")`, JSON columns as JSON text (`JSON.stringify([...])`: PostgreSQL's driver would send a JavaScript array as a PostgreSQL array), integers exactly (past 2^53 as `bigint`, `1234567890123456789n`), bytes as `Buffer.from(base64)`.
- **The rows are inside `run()`**, so editing them in the file is a change `seed -s` and `seed -r` report, like any edit of a seed.
- **No file is written** when a seed of the same name is already there (`seed -d users-data` first), when two tables would get the same seed name (`order_items`, `order__items`), or when a table named doesn't exist. A table without rows gets no seed.
- **Sample data, not a backup.** The rows are in the file: keep large tables to a `--limit`, and use the database's own dump for backups. The seeds are `production = false`; set `true` for data production needs.

### Importing an existing database

`bun run lakes database -i` (PostgreSQL only) reads the tables of the database (its `public` schema, on the write database) and, for each table the project doesn't have yet (no model file of that name in `tables/`), writes what `table -c` writes, with the columns filled in: the model and its interface in `tables/`, and a `create` migration that builds the table as it is. `-t users,orders` (`--tables`) imports only the tables named.

- Names follow the naming strategy, as `table -c` writes them: table `users` becomes `user` / `UserTable`, `order_items` becomes `orderItem` / `OrderItemTable` (file `tables/order-item.ts`, foreign keys `table: 'orderItem'`), columns become camelCase (`user_id` → `userId`). Plurals follow the same rules as `table -c` (`categories` → `category`, `statuses` → `status`, `boxes` → `box`); a table whose name isn't a plural (`person`) keeps it as the key (`tableName = 'person'`); a name that isn't snake_case (`OrderItems`, `order__items`) is left out.
- The interface has the types pg gives back (`bigint` and `numeric` as `string`, an enum as the union of its labels, nullable columns as `?: T | null`). The model sets `primaryKey` when the key isn't `id`, and `timestamps = false` when the table has no `updated_at`.
- The migrations are ordered so that a table comes after the tables its foreign keys reference, so `migrate -u` also builds the database from nothing. What `createTable()` can't write goes into the same migration as SQL (`DB.rawQuery()`): enum types (created before the table, dropped after it), check and multi-column unique constraints, indexes other than plain ones, foreign keys to a table whose name isn't the plural of its key (`person`), and in a cycle of foreign keys the key back to the first table (added by the later table's migration). Generated columns also go in as SQL, `STORED` and nullable as they were, so they work before PostgreSQL 18 too.
- Identity columns (`GENERATED ... AS IDENTITY`) come back as `SERIAL` / `BIGSERIAL`: `DataType` has no identity type. Generated columns are added after the others, so they end up last in a rebuilt table.
- The migrations are recorded as run in this database's `schema_migrations` (`migrate -i` is done for you): the tables are already there, so `migrate -u` doesn't create them again.
- Tables already in the project (their model file is there: never overwritten), LakesORM's own `schema_migrations`, and tables or columns whose names LakesORM can't use are left out, each with the reason; running the import again changes nothing. A column whose name doesn't map back to itself in camelCase (`startedAt` → `started_at`), a type the migration doesn't create (a domain, a type of another schema), or a foreign key to a table no migration creates is reported as a warning.
- After the import, the tables are like the others: `table -a` changes them, `table -d` (or `table -d -a`) deletes their files.

### Column types

`addColumn()` takes a `DataType` (exported):

| Kind | Types |
| --- | --- |
| Numbers | `INT`, `SMALLINT`, `BIGINT`, `SERIAL`, `SMALLSERIAL`, `BIGSERIAL`, `REAL`, `DOUBLE PRECISION`, `NUMERIC`, `NUMERIC(10)`, `NUMERIC(10, 2)`, `MONEY` |
| Text | `TEXT`, `VARCHAR`, `VARCHAR(n)` (any length), `CHAR`, `CHAR(n)`, `UUID` |
| Dates | `DATE`, `TIME`, `TIME WITH TIME ZONE`, `TIMESTAMP`, `TIMESTAMP WITH TIME ZONE`, `INTERVAL` |
| Other | `BOOLEAN`, `JSON`, `JSONB`, `BYTEA`, `INET`, `CIDR`, `MACADDR`, `XML`, `TSVECTOR` |

On SQLite, `SERIAL` types become `INTEGER`, `BYTEA` becomes `BLOB`, and `MONEY`, `INTERVAL`, `INET`, `CIDR`, `MACADDR`, `XML` and `TSVECTOR` are refused (see [SQLite](#sqlite)).

Any other type (an enum or a domain of your database, an extension's type, an array) is given with `sqlType()`, in an imported migration or your own. Its text goes into the SQL as it is, so it only takes a type name; anything else (`;`, `--`) is a `LakesError`:

```typescript
import { sqlType } from "lakesorm";

.addColumn('status', sqlType('user_status'), { nullable: false })
.addColumn('tags', sqlType('text[]'))
```

## Model queries

TypeScript names are camelCase and SQL names snake_case (`firstName` → `first_name`). Rows come back camelCased, with encrypted columns decrypted.

### Models, dependency injection and LakesPool

A model is a `@Singleton` and `@Injectable()` class: the process has one `UserTable`, which the container injects into your services and which `new UserTable()` also returns. The model holds only the table's settings (name, encrypted and hidden columns, relations). Each query started on it makes a new builder, and the builder asks `LakesPool` for a connection only when it runs:

```mermaid
flowchart LR
  subgraph code["Your code"]
    C["new Container().register([UserService])"] -->|builds, injects| S1["UserService<br/>users: UserTable"]
    C --> S2["ReportService<br/>users: UserTable"]
    M["migration, script, test<br/>new UserTable()"]
  end
  S1 --> U
  S2 --> U
  M -.->|the same instance| U
  U["UserTable<br/>@Singleton @Injectable()<br/>settings only, no connection"]
  U -->|"where().get()"| B1["QueryBuilder"]
  U -->|"create()"| B2["CreateBuilder"]
  U -->|"with().get()"| B3["QueryWithBuilder"]
  B1 & B2 & B3 -->|"execute(): LakesPool.connection()"| P{"LakesPool<br/>one pool per database"}
  P -->|in DB.transaction| T["the transaction's client"]
  P -->|write| W[("write database")]
  P -->|"read: replicas first"| R[("replica")]
  P -.->|"read: every replica busy"| W
```

```typescript
import { Container, DB, Injectable } from 'lakesorm';

@Injectable()
export class UserService {
  constructor(private readonly users: UserTable, private readonly orders: OrderTable) {}

  signUp(email: string, firstName: string) {
    return DB.transaction(async () => {            // both models join it: nothing is passed to them
      const user = await this.users.create({ email, firstName });
      await this.orders.create({ userId: user!.id!, total: 0 });
      return user;
    });
  }
}

const container = new Container().register([UserService]);   // builds UserTable and OrderTable once
const service = container.get(UserService);
new UserTable() === container.get(UserTable);                // true
```

| Benefit | Why |
|---|---|
| One instance, injected anywhere | Services, controllers, jobs and migrations share one `UserTable`: no factory to write, and `new UserTable()` costs nothing. |
| No connection in the model | Making or injecting a model opens nothing: the pool opens at the first query, and a test can build models and services with no database. |
| Bounded connections | Every model and builder uses the same pool per database, so connections stay under `CONNECTION_LIMIT` however many models and services you have. |
| Transactions follow the code | Inside `DB.transaction()`, any injected model joins the transaction: no client passed through constructors. |
| Reads and writes routed for you | Writes go to the write database, reads to a replica first, a read right after a write to the write database. |
| Safe under concurrency | The model is shared but holds no query state: each `where()` starts a new builder, so two requests never mix their conditions. |
| Settings read when the query runs | `database-config.ts` and `.env` are read at the first query, not when the model is made. |

`LakesPool` is the ORM's one pool, whatever the database: models, builders, transactions, migrations and the CLI all go through it, and it gives the same behaviour (pool size, wait time, read routing, transactions, errors) on every driver. Under it, each database has a pool of its own, picked by `DB_DRIVER`:

| `DB_DRIVER` | Pool | Connections |
|---|---|---|
| `pgsql` | `PostgresPool` | pg's `Pool` (bundled), with SSL from `SSL_MODE`/`SSL_PATH` |
| `sqlite` | `SqlitePool` | Bun's `bun:sqlite`, one writer at a time (see SQLite) |
| `mysql` | `MySqlPool` | not supported yet: `DB_DRIVER=mysql` is a `ConfigurationError` at the first query |

You never use these pools directly: `DB_DRIVER` chooses one, and the SQL each database needs comes from its dialect.

Keep both decorators on every model (the CLI writes them). A constructor parameter must be an `@Injectable()` class: an interface or a primitive can't be built and throws. Your `tsconfig.json` needs `experimentalDecorators` and `emitDecoratorMetadata`.

### Read

```typescript
const userTable = new UserTable();

await userTable.find(1);                                // row or null
await userTable.firstWhere('email', 'john@doe.com');
await userTable.where('role', 'admin').where('age', '>', 18).latest().limit(10).get();
await userTable.paginate(15, 2);                        // { data, total, perPage, currentPage, lastPage }
await userTable.count();
await userTable.pluck('email');
```

### Write

```typescript
await userTable.create({ firstName: 'John', email: 'john@doe.com' });      // the new row
await userTable.insert([{ firstName: 'Jane', email: 'jane@doe.com' }]);    // the new rows
await userTable.update(1, { firstName: 'Johnny' });                        // the updated row, or null
await userTable.destroy(1);                                                // the count
await orderTable.where('status', 'pending').update({ status: 'paid' });
await userTable.updateOrCreate({ email: 'john@doe.com' }, { firstName: 'John' });
```

### Joins

```typescript
await orderTable.join(userTable, 'userId', 'id').where('users.role', 'vip').get();   // also leftJoin, rightJoin, crossJoin
```

### Relations

```typescript
const users = await userTable.with(userTable.orders()).get();   // users[0].orders -> Order[]
```

### Aliases and aggregates

```typescript
await orderTable.select('userId').selectSum('total', 'revenue').groupBy('userId').get();
// SELECT user_id, SUM(total) AS revenue FROM orders GROUP BY user_id  ->  [{ userId: 1, revenue: 250.5 }]
```

### Hidden columns

The columns in a model's `hidden` never come out of a query: not from a select (even when named in `select()`), a join (the joined model's `hidden` too), a relation, an alias of the column, or the row a `create()`/`update()` returns. `makeVisible()` brings them back for one query:

```typescript
protected override hidden: ColumnNames<User>[] = ['password'];

await userTable.find(1);                                               // { id: 1, email: ... }, no password
const user = await userTable.where('email', email).makeVisible('password').first();   // with password
```

A join by table name (`leftJoin('team', ...)`) uses the `hidden` of that table's model class once it has been made (`new TeamTable()` or an injected model); `join(teamTable, ...)` always does. `pluck()` of a hidden column throws unless it is made visible. `DB.table<User>('users', { hidden: ['password'] })` takes them as an option. `DB.rawQuery()` returns what its SQL selects.

## Query builders

### build() and execute()

Every builder (`selectQuery()`, `createQuery()`, `insertQuery()`, `updateQuery()`, `deleteQuery()`, `upsertQuery()`, `insertUsingQuery()`, `createTable()`...) has `build()`, which returns the SQL and its params without running anything, and `execute()`, which runs it. `build()` gives exactly what `execute()` sends:

| Builder | `build()` returns |
|---|---|
| a SELECT, a write (`createQuery()`, `insertQuery()`, `updateQuery()`, `deleteQuery()`, `upsertQuery()`, `insertUsingQuery()`), a schema builder | `{ sql, params }` |
| `insertQuery()...insertInChunks()` | `[{ sql, params }, ...]`: every INSERT, each with its own `$1, $2…` (a list of one when the rows fit in one) |
| `selectWithQuery()` | `[{ sql, params }]`: the parents' SELECT (the relations' queries depend on the parent rows, so `execute()` makes them) |
| `TransactionBuilder` | prints the statements `commit()` would send (it is not a query builder) |


```typescript
userTable.createQuery().values({ firstName: 'John', email: 'john@doe.com' }).build();
// { sql: 'INSERT INTO users (first_name, email) VALUES ($1, $2) RETURNING *', params: ['John', 'john@doe.com'] }

await orderTable.updateQuery().set('status', 'paid').where('id', 3).execute();
await sessionTable.deleteQuery().all().execute();     // an update or delete without where() needs all()
```

Many rows go in with `insertInChunks()`: several INSERTs of 500 rows (or the size given; fewer when rows have so many columns that one INSERT would pass 30,000 placeholders, under SQLite's 32,766 and PostgreSQL's 65,535). `execute()` runs them in one transaction, so a failure keeps none of the rows (inside `DB.transaction()` or a seed, they join it), and returns every new row. `build()` then gives every INSERT, as a list (one item when the rows fit in one); without `insertInChunks()` it gives the one INSERT, `{ sql, params }`.

Rows don't need the same columns: on PostgreSQL a row that leaves a column out gets `DEFAULT` in the same INSERT. SQLite has no `DEFAULT` in `VALUES`, so there rows that set different columns go in INSERTs of their own, in their order and in one transaction, and keep their defaults: `execute()` does it for you, `insertInChunks().build()` lists those INSERTs, and `build()` alone says so when one statement isn't enough. An `upsertQuery()` on SQLite needs the same columns in every row.

```typescript
await userTable.insertQuery().values(users).insertInChunks().execute();          // 10,000 users: 20 INSERTs of 500
await DB.table('tags').insertQuery().values(tags).insertInChunks(1000).execute();

userTable.insertQuery().values(users).insertInChunks(2).build();
// [{ sql: 'INSERT INTO users (email) VALUES ($1), ($2) RETURNING *', params: [...] }, ...]
```

### TransactionBuilder

```typescript
import { TransactionBuilder } from 'lakesorm';

const tx = new TransactionBuilder();
await tx.begin();
tx.addOperation(async (c) => {
  const q = userTable.createQuery().values({ firstName: 'John', email: 'john@doe.com' }).build();
  await c.query(q.sql, q.params);

  // insertInChunks(): build() gives a list, send each INSERT
  for (const insert of tagTable.insertQuery().values(tags).insertInChunks().build()) {
    await c.query(insert.sql, insert.params);
  }
});
await tx.commit();       // BEGIN, the operations, COMMIT (ROLLBACK on failure)
```

## DB

### DB.table()

A table with no model class, typed by its interface:

```typescript
import { DB } from 'lakesorm';

await DB.table<Log>('logs').where('level', 'error').get();
```

### DB.rawQuery()

```typescript
await DB.rawQuery('SELECT user_id, SUM(price) AS spent FROM orders WHERE status = $1 GROUP BY user_id', ['paid']);
```

Values always go in the params (`$1`, `$2`...), never in the SQL string.

### Transactions

```typescript
const order = await DB.transaction(async () => {
  const user = await userTable.create({ firstName: 'John', email: 'john@doe.com' });
  return orderTable.create({ userId: user!.id!, total: 200 });
});                      // committed, or rolled back if the callback throws; a nested call is a savepoint

await DB.beginTransaction();
try {
  await userTable.create({ firstName: 'Jane', email: 'jane@doe.com' });
  await DB.commit();
} catch (error) {
  await DB.rollBack();
  throw error;
}

await DB.disconnect();   // ends every pool
```

### Row locks

Inside a transaction, a SELECT can lock the rows it reads until the transaction ends:

```typescript
await DB.transaction(async () => {
  const item = await stockTable.where('sku', 'A1').lockForUpdate().first();   // ... FOR UPDATE
  await stockTable.where('sku', 'A1').update({ quantity: item!.quantity - 1 });
});
```

- **`lockForUpdate()`** (`FOR UPDATE`): no other transaction can change, delete or lock the rows until yours ends; one that tries waits for your COMMIT, then sees the new values. For "read, then write": stock, balances, claiming a job.
- **`sharedLock()`** (`FOR SHARE`): others can still read and share-lock the rows, but nobody can change or delete them. For rows a write depends on (the order a new line belongs to).
- **Options:** `{ noWait: true }` (`NOWAIT`: a `QueryError` at once when another transaction holds a row), `{ skipLocked: true }` (`SKIP LOCKED`: leaves those rows out, for job queues), `{ of: ['orders', 'users'] }` (with joins, the tables to lock; without it, only the query's own table). On `with()`/`selectWithQuery()` the parents are locked, and `{ related: true }` locks each relation's rows too.
- **Only inside a transaction** (`DB.transaction()`, after `DB.beginTransaction()`, a seed or a migration): elsewhere the lock would end with the query, so it is a `LakesError`. A locked read runs on the write database, never on a replica. Not with `groupBy()` or aggregates; `count()`/`exists()` lock the matched rows in a subquery.
- **SQLite** adds nothing to the SQL: a transaction there already holds the whole database for writing from its `BEGIN`.

```typescript
// a job queue: each worker takes up to 10 jobs no other worker holds
await DB.transaction(async () => {
  const jobs = await jobTable.where('status', 'pending').orderBy('id').limit(10).lockForUpdate({ skipLocked: true }).get();
  for (const job of jobs) await jobTable.where('id', job.id).update({ status: 'running' });
});
```

## Tools

### Encrypted columns and ids

Set `APP_KEY` first (`bun run lakes key -g`), then list the columns in the model:

```typescript
protected override encryptedColumns: ColumnNames<User>[] = ['telephone'];   // TEXT columns, random IV: can't be searched
protected override encryptedIds: ColumnNames<User>[] = ['id'];              // deterministic: lookups and joins still work
```

### Hashing passwords

`LakesCrypto.hash()` makes a one-way hash to save in place of a password (or any secret you only need to check). `LakesCrypto.checkHash()` tells whether a text matches it:

```typescript
import { LakesCrypto } from 'lakesorm';

// sign-up: save the hash, never the password
const passwordHash = await LakesCrypto.hash(password);
await userTable.create({ email, passwordHash });

// login
const user = await userTable.where('email', email).makeVisible('passwordHash').first();   // passwordHash is hidden
if (!user || !await LakesCrypto.checkHash(password, user.passwordHash)) {
  throw new Error('wrong email or password');
}
```

- argon2id by default, with a random salt: hashing the same password twice gives two different hashes, so the column can't be searched; find the row by another column (email) and check the password against its hash.
- The settings are stored in the hash, so `checkHash()` needs none. To choose them: `LakesCrypto.hash(password, { algorithm: 'bcrypt', cost: 12 })` or `{ memoryCost: 65536, timeCost: 3 }` for argon2 (`HashOptions`).
- `checkHash()` is `false` for an empty text or no saved hash (`null`, `undefined`, `''`); a saved value that isn't a hash (plain text) is a `LakesError`.
- It doesn't use `APP_KEY`: changing `APP_KEY` never breaks saved hashes. Don't put a hash in `encryptedColumns`.
- Use a `VARCHAR(255)` or `TEXT` column (an argon2id hash is about 100 characters), and add it to the model's `hidden` so it never leaves in a row.

### UUIDs

```typescript
import { uuidv4, uuidv7, uuidv7Date } from 'lakesorm';

const id = uuidv7();     // time-ordered; uuidv4() is random
uuidv7Date(id);          // the Date it was made
```

### Errors

Every error is a `LakesError` (its message starts with `LakesORM: `): `ConfigurationError`, `ConnectionError`, or `QueryError` (`sql`, `code`, `constraint`...).

```typescript
import { QueryError } from 'lakesorm';

try {
  await userTable.create({ firstName: 'Jane', email: 'jane@doe.com' });
} catch (error) {
  if (error instanceof QueryError && error.code === '23505') { /* email already used */ }
  throw error;
}
```

For a `ConfigurationError` or a `ConnectionError`, `bun run lakes database -k` checks every setting and every database at once and says which one is wrong (see [Checking the databases](#checking-the-databases)); SSL failures are listed in [SSL/TLS](#ssltls).

### Logging

```typescript
import { setLakesLogger } from 'lakesorm';

setLakesLogger({ info: (m) => appLog.info(m), warn: (m, d) => appLog.warn(m, d), error: (m, d) => appLog.error(m, d) });
setLakesLogger(null);    // silent
```
