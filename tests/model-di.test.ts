import { afterEach, expect, test } from "bun:test";
import { Container, Injectable, Singleton } from "../container";
import { BaseModel } from "../src/database/lakes/models/model";
import { LakesPool } from "../src/database/lakes/tools/lakes-pool";

interface Account { readonly id?: number; email: string }

@Singleton
@Injectable()
class AccountTable extends BaseModel<Account> {
  protected override tableName = "accounts";
  constructor() { super("accounts"); }
}

@Injectable()
class AccountService {
  constructor(public readonly accounts: AccountTable) {}
}

@Injectable()
class BillingService {
  constructor(public readonly accounts: AccountTable) {}
}

const savedUrl = process.env.DATABASE_URL;
afterEach(() => {
  if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
});

test("the container injects the model's one instance: the same one new AccountTable() gives", () => {
  const container = new Container().register([AccountService, BillingService]);

  const injected = container.get(AccountService).accounts;
  expect(injected).toBeInstanceOf(AccountTable);
  expect(container.get(BillingService).accounts).toBe(injected);
  expect(container.get(AccountTable)).toBe(injected);
  expect(new AccountTable()).toBe(injected);
});

test("making and injecting a model opens no connection; its queries share the pool of their database", async () => {
  const url = "postgres://di-test@localhost:5432/di_test";
  process.env.DATABASE_URL = url;
  process.env.DB_DRIVER = "pgsql";
  LakesPool.delete(url);

  const accounts = new Container().register([AccountService]).get(AccountService).accounts;
  expect(LakesPool.get(url)).toBeUndefined();

  const sent: string[] = [];
  LakesPool.set(url, { query: async (sql: string) => { sent.push(sql); return { rows: [], rowCount: 0 }; } } as never);
  try {
    await accounts.selectQuery().where("email", "a@b.c").execute();
    await new AccountTable().selectQuery().where("id", 1).execute();
    expect(sent).toHaveLength(2);   // both queries, from two builders, on the one shared pool
  } finally {
    LakesPool.delete(url);
  }
});
