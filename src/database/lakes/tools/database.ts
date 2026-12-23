import type { PoolClient, QueryResult } from 'pg';
import type { LakesPool } from './lakes-pool';
import { randomUUID } from 'crypto';
import type { BuiltQuery } from '../interfaces/structure';
import type { LakesOrm } from '../interfaces/driver';
import { LakesError } from './lakes-error';
import { LakesCrypto } from './lakes-crypto';
import { DatabaseConnection, transactionOperations, transactions } from './connection';
import { HydratorService } from '../hydrator/hydrator.service';

export type { TransactionContext } from '../interfaces/transaction';

/**
 * The base of the query builders and models: one table's queries. It does not do the work itself:
 * it puts together
 * - a DatabaseConnection: where queries run (the pool, or the open transaction) and how they are sent;
 * - a HydratorService: rows from the database to the application and back (its LakesNamingStrategy for the names,
 *   its RowMapper for each row, with LakesCrypto for APP_KEY and the encrypted columns).
 * The protected methods below are kept for the subclasses (models included) and pass the work on.
 */
export class Database {

    /** @deprecated use `transactions` from './connection'. */
    protected static readonly transactions = transactions;
    /** @deprecated use `transactionOperations` from './connection'. */
    protected static readonly transactionOperations = transactionOperations;

    protected readonly connection = new DatabaseConnection();
    // the encrypted columns are read on every use: a model sets them after it was made
    protected readonly hydrator = new HydratorService(() => ({ values: this.encryptedColumns, ids: this.encryptedIds }));

    // column names in snake_case
    protected encryptedColumns: string[] = [];

    // id columns stored encrypted and still searchable: the id, and foreign keys that point at one
    protected encryptedIds: string[] = [];

    // whether an update sets updated_at = NOW(): models do, DB.table() only when asked
    protected touchesUpdatedAt: boolean = true;

    /** The driver and where queries run (tests replace it with a fake). */
    protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
    protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

    /** DB_DRIVER from .env when the builder was made. */
    public get driver(): string { return this.connection.driver; }

    public withTimestamps(on: boolean): this
    {
        this.touchesUpdatedAt = on;
        return this;
    }

    public withEncryptedIds(columns: string[]): this
    {
        this.encryptedIds = columns.map((column) => this.camelToSnakeCase(column));
        return this;
    }

    // ---- queries: passed on to the connection ----

    /** Sends one query; a failure comes back as a ConnectionError or a QueryError. */
    protected sendQuery(sql: string, params: unknown[] = [], connection?: LakesPool | PoolClient): Promise<QueryResult | QueryResult[]>
    {
        return this.connection.sendQuery(sql, params, connection);
    }

    protected runQuery<T>(query: BuiltQuery): Promise<T[]>
    {
        return this.connection.rows<T>(query);
    }

    protected executeOne<T>(query: BuiltQuery): Promise<T | null>
    {
        return this.connection.firstRow<T>(query);
    }

    /** The shared pool, also inside a DB.transaction(). */
    protected sharedPool(): LakesPool
    {
        return this.connection.sharedPool();
    }

    protected connectClient(pool: LakesPool): Promise<PoolClient>
    {
        return this.connection.connectClient(pool);
    }

    // ---- rows: passed on to the hydrator ----

    protected camelToSnakeCase(str: string): string
    {
        return this.hydrator.column(str);
    }

    protected convertKeysToSnakeCase(obj: Record<string, unknown>): Record<string, unknown>
    {
        const row = this.hydrator.dehydrate(obj);

        // the keys of a row become column names in the SQL: a row built from a request must not bring its own SQL
        for (const column of Object.keys(row)) this.sqlName(column);

        return row;
    }

    // ---- the parts of a query that can't be parameters (names, operators, ORDER BY, LIMIT): checked before they go into the SQL ----

    // a name, or table.name, or * / table.*
    private static readonly IDENTIFIER = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:[A-Za-z_][A-Za-z0-9_]*|\*)$/;

    private static readonly OPERATORS = new Set(['=', '!=', '<>', '>', '<', '>=', '<=', 'LIKE', 'ILIKE', '@>', 'IS NULL', 'IS NOT NULL']);

    // operators where() used to accept that never made valid SQL there
    private static readonly OPERATOR_HINTS: Record<string, string> = {
        'IN': 'use whereIn(column, values)',
        'NOT IN': 'where() cannot take a list: use whereIn() on the values to keep, or DB.rawQuery()',
        '->': 'use whereJsonEquals(column, path, value)',
        '->>': 'use whereJsonEquals(column, path, value)',
    };

    /** A table or column name as it goes into the SQL: snake_case, only letters, digits and _ (users.id and * allowed). */
    protected sqlName(name: string, what: 'column' | 'table' = 'column'): string
    {
        const snake = this.camelToSnakeCase(String(name));

        if (!Database.IDENTIFIER.test(snake)) {
            throw new LakesError(`LakesORM: '${name}' is not a valid ${what} name: use letters, digits and _ only (a column may name its table: users.id)`);
        }

        return snake;
    }

    /** A comparison operator of where() or a join. */
    protected sqlOperator(operator: string): string
    {
        const upper = String(operator).trim().toUpperCase();
        if (Database.OPERATORS.has(upper)) return upper;

        const hint = Database.OPERATOR_HINTS[upper];
        throw new LakesError(hint
            ? `LakesORM: where() does not take '${operator}': ${hint}`
            : `LakesORM: '${operator}' is not a supported operator (=, !=, <>, >, <, >=, <=, LIKE, ILIKE, @>)`);
    }

    /** ASC or DESC (asc / desc accepted). */
    protected sqlDirection(direction: string): 'ASC' | 'DESC'
    {
        const upper = String(direction).toUpperCase();
        if (upper === 'ASC' || upper === 'DESC') return upper;

        throw new LakesError(`LakesORM: orderBy() takes 'ASC' or 'DESC', not '${direction}'`);
    }

    /** A LIMIT or OFFSET: a whole number, 0 or more. */
    protected sqlCount(count: number, what: 'limit' | 'offset'): number
    {
        if (!Number.isInteger(count) || count < 0) {
            throw new LakesError(`LakesORM: ${what}() takes a whole number of 0 or more, not ${String(count)}`);
        }

        return count;
    }

    /**
     * One where() condition as it is sent. null with = or != means IS NULL / IS NOT NULL (= NULL matches no row);
     * undefined is refused, as a value missing by mistake (it would leave its placeholder without a value).
     */
    protected whereCondition(column: string, operator: string, value: unknown): { column: string; operator: string; param?: unknown; hasParam: boolean }
    {
        const name = this.sqlName(column);
        const op = this.sqlOperator(operator);

        if (op === 'IS NULL' || op === 'IS NOT NULL') return { column: name, operator: op, hasParam: false };

        if (value === undefined) {
            throw new LakesError(`LakesORM: where('${column}') was given undefined: give it a value, or use whereNull('${column}')`);
        }

        if (value === null) {
            if (op === '=') return { column: name, operator: 'IS NULL', hasParam: false };
            if (op === '!=' || op === '<>') return { column: name, operator: 'IS NOT NULL', hasParam: false };
            throw new LakesError(`LakesORM: where('${column}', '${op}', null) can't match any row: use whereNull() or whereNotNull()`);
        }

        return { column: name, operator: op, param: this.idParam(column, value, op), hasParam: true };
    }

    /** The values of whereIn(), as they are sent. */
    protected whereInParams(column: string, values: unknown[]): unknown[]
    {
        this.sqlName(column);

        if (values.some((value) => value === undefined)) {
            throw new LakesError(`LakesORM: whereIn('${column}') was given undefined in its list`);
        }

        return values.map((value) => this.idParam(column, value));
    }

    protected camelizeKeys<T>(obj: T, nested: boolean = false): T
    {
        return this.hydrator.hydrate(obj, nested);
    }

    protected camelizeList<T>(objRows: T[]): T[]
    {
        return this.hydrator.hydrateAll(objRows);
    }

    // ---- encryption: passed on to LakesCrypto (APP_KEY from the environment) ----

    protected cipher(): LakesCrypto
    {
        return LakesCrypto.fromEnv();
    }

    protected decryptValue(value: unknown): unknown
    {
        return LakesCrypto.decryptColumn(value);
    }

    protected dbEncryption(value: string): string
    {
        return LakesCrypto.encryptColumn(value);
    }

    protected encryptId(value: unknown): unknown
    {
        return LakesCrypto.encryptId(value);
    }

    protected decryptId(value: unknown): unknown
    {
        return LakesCrypto.decryptId(value);
    }

    // ---- ids ----

    // a value compared with an encrypted id has to be encrypted the same way
    protected idParam(column: string, value: unknown, operator: string = '='): unknown
    {
        const own = this.camelToSnakeCase(this.ownColumn(column));

        // a value encrypted with a random IV never equals its plaintext, nor another encryption of it
        if (this.encryptedColumns.includes(own)) {
            throw new LakesError(`LakesORM: '${column}' is an encrypted column (random IV): a query can't search or compare it; search on another column`);
        }

        if (!this.encryptedIds.includes(own)) return value;

        if (operator !== '=' && operator !== '!=') {
            throw new LakesError(`LakesORM: '${operator}' cannot be used on '${column}', an encrypted id only supports =, != and whereIn`);
        }

        return this.encryptId(value);
    }

    // a column can be written with this table's name in front, as a join needs (users.id)
    private ownColumn(column: string): string
    {
        const tableName = (this as { tableName?: string }).tableName;

        return tableName && column.startsWith(`${tableName}.`) ? column.slice(tableName.length + 1) : column;
    }

    protected newId(): string
    {
        return randomUUID();
    }

    // the database cannot generate an encrypted id: rows without one get a UUID
    protected withIds<R>(rows: R[]): R[]
    {
        if (!this.encryptedIds.includes('id')) return rows;

        return rows.map((row) => (row as { id?: unknown }).id == null ? { ...row, id: this.newId() } : row);
    }
}
