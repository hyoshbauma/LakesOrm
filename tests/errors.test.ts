import { afterEach, expect, spyOn, test } from "bun:test";
import {
  ConfigurationError, ConnectionError, LakesError, QueryError, describeFailure, toLakesOrmError,
} from "../src/database/lakes/tools/lakes-error";
import { DB } from "../src/database/lakes/models/table";
import { TransactionBuilder } from "../src/database/lakes/builder/query-transaction";
import { LakesFilesService } from "../src/database/lakes/lakes-files.service";
import { LakesCrypto } from "../src/database/lakes/tools/lakes-crypto";
import { Container } from "../container";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";

process.env.DB_DRIVER = "pgsql";
spyOn(console, "log").mockImplementation(() => {});
spyOn(console, "error").mockImplementation(() => {});

// what pg throws when PostgreSQL rejects a query
function pgError(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { severity: "ERROR", code, ...extra });
}

// a driver whose queries fail with `error`
function failing(error: unknown) {
  return { driver: "pgsql", db: { query: async () => { throw error; } } };
}

interface User { readonly id?: number; email: string }

// the pool of DATABASE_URL, replaced by a fake one until the end of the test
const restorePools: Array<() => void> = [];
function withPool<T>(pool: unknown, make: () => T): T {
  const key = process.env.DATABASE_URL;
  const original = LakesPool.get(key);
  LakesPool.set(key, pool as any);
  restorePools.push(() => { if (original) LakesPool.set(key, original); else LakesPool.delete(key); });
  return make();
}

afterEach(() => {
  process.env.DB_DRIVER = "pgsql";
  restorePools.splice(0).forEach((restore) => restore());
});

// --- turning driver errors into LakesORM errors ---------------------------------------------

test("a unique violation becomes a QueryError with the SQL, the code and a readable message, without the values", () => {
  const cause = pgError("23505", 'duplicate key value violates unique constraint "users_email_key"', {
    table: "users", constraint: "users_email_key", detail: "Key (email)=(john@doe.com) already exists.",
  });
  const error = toLakesOrmError(cause, { sql: "INSERT INTO users (email) VALUES ($1)" }) as QueryError;

  expect(error).toBeInstanceOf(QueryError);
  expect(error).toBeInstanceOf(LakesError);
  expect(error.name).toBe("QueryError");
  expect(error.message).toBe("LakesORM: query failed: a row with the same value already exists on users (constraint users_email_key): the column must be unique.");
  expect(error.message).not.toContain("john@doe.com");
  expect(error).toMatchObject({ sql: "INSERT INTO users (email) VALUES ($1)", code: "23505", constraint: "users_email_key", table: "users" });
  expect(error.detail).toContain("john@doe.com");   // there for the developer, not in the message
  expect(error.cause).toBe(cause);
});

test("common PostgreSQL errors get a message that says what to do", () => {
  const message = (code: string, text: string, extra = {}) => (toLakesOrmError(pgError(code, text, extra)) as Error).message;

  expect(message("42P01", 'relation "users" does not exist')).toBe('LakesORM: query failed: relation "users" does not exist: create the table first (bun lakes migrate -u).');
  expect(message("42703", 'column "nickname" does not exist')).toContain("the model's interface and the table's columns differ");
  expect(message("23502", "null value", { column: "email", table: "users" })).toContain("column email cannot be null on users");
  expect(message("23503", "fk", { table: "orders", constraint: "orders_user_id_fkey" })).toContain("points to a row that does not exist");
  expect(message("XX000", "something unusual")).toBe("LakesORM: query failed: something unusual.");
  expect(message("22P02", "invalid input syntax for type integer", { hint: "Use a number." })).toContain("Hint: Use a number.");
});

test("a value PostgreSQL rejects (SQLSTATE 22...) is not copied into the message: it stays on the cause", () => {
  const cause = pgError("22P02", 'invalid input syntax for type integer: "4111111111111111x"', { table: "payments" });
  const error = toLakesOrmError(cause) as QueryError;

  expect(error.message).toBe("LakesORM: query failed: a value has the wrong type for its column on payments.");
  expect(describeFailure(error)).not.toContain("4111111111111111x");
  expect(error.cause).toBe(cause);
  expect((toLakesOrmError(pgError("22003", 'value "99999999999" is out of range for type integer')) as Error).message).not.toContain("99999999999");
});

test("a connection failure becomes a ConnectionError naming the server, never the password", () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
  const error = toLakesOrmError(refused, { connectionString: "postgres://app:s3cret@db.example:5433/shop" }) as ConnectionError;

  expect(error).toBeInstanceOf(ConnectionError);
  expect(error.code).toBe("ECONNREFUSED");
  expect(error.message).toBe("LakesORM: could not connect to PostgreSQL at db.example:5433/shop: the connection was refused (no server listening on that host and port). Check DATABASE_URL (or src/database/lakes/database-config.ts) and that the server is running");
  expect(error.message).not.toContain("s3cret");
  expect(error.message).not.toContain("app:");

  const auth = toLakesOrmError(pgError("28P01", 'password authentication failed for user "app"')) as ConnectionError;
  expect(auth).toBeInstanceOf(ConnectionError);
  expect(auth.message).toContain("the user name or password is wrong");
  expect((toLakesOrmError(pgError("3D000", "database does not exist")) as Error).message).toContain("the database does not exist");
});

test("an SSL failure is a ConnectionError that says what to set: SSL_PATH, the host name, a new certificate, SSL_MODE", () => {
  const url = { connectionString: "postgres://app:s3cret@db.example:5432/shop" };
  const tls = (code: string, message = "tls failure") => toLakesOrmError(Object.assign(new Error(message), { code }), url) as ConnectionError;

  for (const code of ["SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]) {
    const error = tls(code);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.code).toBe(code);
    expect(error.message).toBe(`LakesORM: could not connect to PostgreSQL at db.example:5432/shop: the server's SSL certificate could not be verified (${code}): set SSL_PATH to the CA certificate that signed it (.pem or .crt)`);
  }
  expect(tls("ERR_TLS_CERT_ALTNAME_INVALID").message).toContain("is not for this host name");
  expect(tls("CERT_HAS_EXPIRED").message).toContain("is not valid now (CERT_HAS_EXPIRED)");

  const noSsl = toLakesOrmError(new Error("The server does not support SSL connections"), url) as ConnectionError;
  expect(noSsl).toBeInstanceOf(ConnectionError);
  expect(noSsl.message).toContain("the server does not accept SSL connections: turn SSL on in PostgreSQL, or set SSL_MODE=false");
  expect(noSsl.message).not.toContain("s3cret");

  // the server only accepts SSL connections
  const required = toLakesOrmError(pgError("28000", 'no pg_hba.conf entry for host "10.0.0.5", user "app", database "shop", no encryption')) as ConnectionError;
  expect(required).toBeInstanceOf(ConnectionError);
  expect(required.message).toContain("no encryption: the server requires SSL, set SSL_MODE=true");
});

test("an application's own error, and a LakesError, are passed through unchanged", () => {
  const own = new Error("payment refused");
  const lakes = new LakesError("already explained");
  expect(toLakesOrmError(own)).toBe(own);
  expect(toLakesOrmError(lakes)).toBe(lakes);
  expect(toLakesOrmError("a string")).toBe("a string");
  expect(lakes.message).toBe("LakesORM: already explained");
});

// --- where the ORM sends queries --------------------------------------------------------------

test("a model query, a write builder, a delete and DB.rawQuery() all fail with a QueryError carrying their SQL", async () => {
  const error = pgError("42P01", 'relation "users" does not exist');
  const users = DB.table<User>("users");

  const select = users.where("email", "a@b.c");
  (select as any).lakesOrm = failing(error);
  await expect(select.get()).rejects.toMatchObject({ name: "QueryError", code: "42P01", sql: "SELECT * FROM users WHERE email = $1" });

  const insert = users.createQuery().values({ email: "a@b.c" });
  (insert as any).lakesOrm = failing(error);
  await expect(insert.execute()).rejects.toBeInstanceOf(QueryError);

  const remove = users.deleteQuery().where("email", "a@b.c");
  (remove as any).lakesOrm = failing(error);
  await expect(remove.execute()).rejects.toMatchObject({ sql: "DELETE FROM users WHERE email = $1" });

  const pools = LakesPool as unknown as Map<string | undefined, unknown>;
  const key = process.env.DATABASE_URL;
  const saved = pools.get(key);
  pools.set(key, { ending: false, query: async () => { throw error; } });
  try {
    await expect(DB.rawQuery("SELECT * FROM users")).rejects.toMatchObject({ name: "QueryError", sql: "SELECT * FROM users" });
  } finally {
    if (saved) pools.set(key, saved); else pools.delete(key);
  }
});

test("an unsupported DB_DRIVER fails at the first query with a ConfigurationError, not at import", async () => {
  process.env.DB_DRIVER = "mysql";
  const users = DB.table<User>("users");                 // no error yet

  await expect(users.where("email", "a@b.c").get()).rejects.toThrow(
    "LakesORM: DB_DRIVER 'mysql' is not supported yet; LakesORM runs on PostgreSQL",
  );
  await expect(users.where("email", "a@b.c").get()).rejects.toBeInstanceOf(ConfigurationError);
});

test("without DATABASE_URL, the first query says so instead of trying localhost", async () => {
  const saved = { url: process.env.DATABASE_URL, host: process.env.PGHOST, db: process.env.PGDATABASE };
  delete process.env.DATABASE_URL; delete process.env.PGHOST; delete process.env.PGDATABASE;
  const pools = LakesPool as unknown as Map<string | undefined, unknown>;
  const registered = pools.get(undefined);
  pools.delete(undefined);
  try {
    await expect(DB.table<User>("users").where("email", "a@b.c").get()).rejects.toThrow("LakesORM: DATABASE_URL is not set");
  } finally {
    if (registered) pools.set(undefined, registered);
    if (saved.url !== undefined) process.env.DATABASE_URL = saved.url;
    if (saved.host !== undefined) process.env.PGHOST = saved.host;
    if (saved.db !== undefined) process.env.PGDATABASE = saved.db;
  }
});

test("in a TransactionBuilder, a query PostgreSQL rejects comes back as a QueryError and the transaction rolls back", async () => {
  const statements: string[] = [];
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.startsWith("INSERT")) throw pgError("23505", "duplicate key", { constraint: "users_email_key" });
      return { rows: [] };
    },
    release: () => {},
  };
  const tx = withPool({ connect: async () => client }, () => new TransactionBuilder());
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("INSERT INTO users (email) VALUES ($1)", ["a@b.c"]); });

  await expect(tx.commit()).rejects.toMatchObject({ name: "QueryError", code: "23505", sql: "INSERT INTO users (email) VALUES ($1)" });
  expect(statements).toEqual(["BEGIN", "INSERT INTO users (email) VALUES ($1)", "ROLLBACK"]);
});

test("waiting longer than CONNECTION_WAIT_TIME for a connection is a ConnectionError that says what to raise", async () => {
  const busy = { connect: async () => { throw new Error("timeout exceeded when trying to connect"); } };
  const tx = withPool(busy, () => new TransactionBuilder());
  await tx.begin();
  const error = await tx.commit().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConnectionError);
  expect((error as Error).message).toContain("was free within the wait time");
  expect((error as Error).message).toContain("Raise CONNECTION_LIMIT or CONNECTION_WAIT_TIME");
});

test("a failure to take a client from the pool is a ConnectionError", async () => {
  const refused = { connect: async () => { throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }); } };
  const tx = withPool(refused, () => new TransactionBuilder());
  await tx.begin();
  await expect(tx.commit()).rejects.toBeInstanceOf(ConnectionError);
});

// --- errors the ORM raises itself -------------------------------------------------------------

test("the ORM's own errors are LakesErrors", async () => {
  expect(() => DB.table<User>("users").deleteQuery().build()).toThrow(LakesError);
  expect(() => new LakesCrypto(Buffer.alloc(32, 1)).decrypt("not encrypted")).toThrow(LakesError);
  await expect(DB.commit()).rejects.toBeInstanceOf(LakesError);
});

test("deleting a table that has no files is an error, not a silent success", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  files.getDatabaseTable = async () => null;

  await expect(files.deleteTableFiles("ghosts")).rejects.toThrow("LakesORM: no table named ghosts: no model file or migration of it");
});

test("the container names a class that was never registered", () => {
  class NotRegistered {}
  expect(() => new Container().get(NotRegistered)).toThrow("LakesORM: NotRegistered is not registered in the container");
});

// --- what the CLI prints ----------------------------------------------------------------------

test("the CLI prints a LakesORM error as its message, with the SQL and the cause; anything else in full", () => {
  const query = toLakesOrmError(pgError("42P01", 'relation "users" does not exist'), { sql: "SELECT *\n  FROM users" });
  expect(describeFailure(query)).toBe(
    'LakesORM: query failed: relation "users" does not exist: create the table first (bun lakes migrate -u).\n  SQL: SELECT * FROM users',
  );

  const wrapped = new LakesError("migration widgets failed and was rolled back: boom", { cause: new Error("boom") });
  expect(describeFailure(wrapped)).toBe("LakesORM: migration widgets failed and was rolled back: boom");

  const withCause = new LakesError("could not write file.ts", { cause: new Error("EACCES: permission denied") });
  expect(describeFailure(withCause)).toBe("LakesORM: could not write file.ts\n  caused by: EACCES: permission denied");

  const unexpected = new TypeError("x is undefined");
  expect(describeFailure(unexpected)).toContain("TypeError: x is undefined");
});

test("the deprecated names are gone: LakesOrmError, LakesCtlFacade, take()", async () => {
  const lakes: Record<string, unknown> = await import("../index");
  expect(new (lakes.QueryError as typeof QueryError)("query failed")).toBeInstanceOf(LakesError);
  expect(lakes.LakesOrmError).toBeUndefined();
  expect(lakes.LakesCtlFacade).toBeUndefined();
  expect("take" in DB.table<User>("users").query()).toBe(false);

  // LakesCtlFacade was removed: getLakesCtlOf() gives a LakesCtlService
  expect(new lakes.LakesServiceProvider().getLakesCtlOf()).toBeInstanceOf(lakes.LakesCtlService);
  expect("LakesCtlFacade" in lakes).toBe(false);
});

test("a refused connection to a host with several addresses (an AggregateError without a message) still says why", () => {
  const aggregate = Object.assign(new AggregateError([new Error("connect ECONNREFUSED ::1:5432")], ""), { code: "ECONNRESET" });
  const error = toLakesOrmError(aggregate, { connectionString: "postgres://u:p@localhost:5432/shop" }) as Error;

  expect(error.message).toContain("at localhost:5432/shop: connect ECONNREFUSED ::1:5432.");
});
