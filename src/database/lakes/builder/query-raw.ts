// query-raw.ts
import { DatabaseConnection } from "../tools/connection";
import { HydratorService } from "../hydrator/hydrator.service";

/** Runs SQL written by hand, on the same connection pool as the other builders. */
export class RawQueryBuilder {
  // no encrypted columns: the rows only get camelCase keys
  constructor(
    private readonly connection: DatabaseConnection = new DatabaseConnection(),
    private readonly hydrator: HydratorService = new HydratorService(),
  ) {}

  /**
   * Run `sql` with `params` bound to its placeholders ($1, $2, ...) and return the rows,
   * with camelCase keys as every other query returns them. Values belong in `params`,
   * never in the SQL text: the database receives them apart from the SQL, so they can't change it.
   */
  async run<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = await this.connection.rows<T>({ sql, params });

    return this.hydrator.hydrateAll(rows);
  }
}
