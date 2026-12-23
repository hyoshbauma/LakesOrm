import type { PoolClient, QueryResult } from 'pg';
import type { LakesPool } from './lakes-pool';
import { randomUUID } from 'crypto';
import type { BuiltQuery } from '../interfaces/structure';
import type { LakesOrm } from '../interfaces/driver';
import { LakesOrmError } from '../errors';
import { CryptoAes256C } from '../tools/crypto';
import { DatabaseConnection, transactionOperations, transactions } from './connection';
import { Hydrator } from './hydrator';

export type { TransactionContext } from './connection';

/**
 * The base of the query builders and models: one table's queries. It does not do the work itself:
 * it puts together
 * - a DatabaseConnection: where queries run (the pool, or the open transaction) and how they are sent;
 * - a Hydrator: rows from the database to the application and back (its NamingStrategy for the names,
 *   its ColumnEncryption for APP_KEY and the encrypted columns, its RowMapper for each row).
 * The protected methods below are kept for the subclasses (models included) and pass the work on.
 */
export class Database {

    /** @deprecated use `transactions` from './connection'. */
    protected static readonly transactions = transactions;
    /** @deprecated use `transactionOperations` from './connection'. */
    protected static readonly transactionOperations = transactionOperations;

    protected readonly connection = new DatabaseConnection();
    // the encrypted columns are read on every use: a model sets them after it was made
    protected readonly hydrator = new Hydrator(() => ({ values: this.encryptedColumns, ids: this.encryptedIds }));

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
        return this.hydrator.dehydrate(obj);
    }

    protected camelizeKeys<T>(obj: T, nested: boolean = false): T
    {
        return this.hydrator.hydrate(obj, nested);
    }

    protected camelizeList<T>(objRows: T[]): T[]
    {
        return this.hydrator.hydrateAll(objRows);
    }

    // ---- encryption: passed on to the hydrator's column encryption ----

    protected cipher(): CryptoAes256C
    {
        return this.hydrator.encryption.cipher();
    }

    protected decryptValue(value: unknown): unknown
    {
        return this.hydrator.encryption.decrypt(value);
    }

    protected dbEncryption(value: string): string
    {
        return this.hydrator.encryption.encrypt(value);
    }

    /** @deprecated misspelled: use dbEncryption(). */
    protected dbEcncryption(value: string): string
    {
        return this.dbEncryption(value);
    }

    protected encryptId(value: unknown): unknown
    {
        return this.hydrator.encryption.encryptId(value);
    }

    protected decryptId(value: unknown): unknown
    {
        return this.hydrator.encryption.decryptId(value);
    }

    // ---- ids ----

    // a value compared with an encrypted id has to be encrypted the same way
    protected idParam(column: string, value: unknown, operator: string = '='): unknown
    {
        if (!this.encryptedIds.includes(this.camelToSnakeCase(this.ownColumn(column)))) return value;

        if (operator !== '=' && operator !== '!=') {
            throw new LakesOrmError(`LakesORM: '${operator}' cannot be used on '${column}', an encrypted id only supports =, != and whereIn`);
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
