// query-raw.ts
// RawQueryBuilder: what DB.rawQuery() runs.
import { LakesPool } from "../tools/lakes-pool";

/** Runs SQL written by hand, on the same connection pool as the other builders. */
export class RawQueryBuilder {
  // no encrypted columns: the connection's hydrator only gives the rows camelCase keys
  constructor(private readonly connection: LakesPool = new LakesPool()) {}

  /**
   * Run `sql` with `params` bound to its placeholders ($1, $2, ...) and return the rows,
   * with camelCase keys as every other query returns them. Values belong in `params`,
   * never in the SQL text: the database receives them apart from the SQL, so they can't change it.
   */
  async run<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = await this.connection.rows<T>({ sql, params });

    return this.connection.hydrator.hydrateAll(rows);
  }
}
