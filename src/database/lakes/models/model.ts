import { CreateBuilder, DeleteQueryBuilder, InsertBuilder, InsertSelectBuilder, UpdateBuilder, UpdateSelectBuilder, UpsertQueryBuilder } from "../builder/query-mutations";
import { QueryBuilder } from "../builder/query-builder";
import { JoinableQueryBuilder } from "../builder/query-joins";
import { QueryWithBuilder } from "../builder/query-relationship";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../builder/query-structure";
import type { DatabaseSchema } from "../interfaces/schema";
import type { ColumnNames, ColumnType } from "../types/type-db";


/**
 * Base class of every table model. A model names its table and which columns
 * are encrypted, and hands out query builders already configured for it.
 */
export abstract class BaseModel<T extends object = DatabaseSchema> {

  protected tableName: string;
  // columns to encrypt
  protected encryptedColumns: ColumnNames<T>[] = [];
  // columns to hide
  protected hidden: ColumnNames<T>[] = [];
  // id columns to store encrypted: the id, and foreign keys that point at an encrypted id
  protected encryptedIds: ColumnNames<T>[] = [];

  constructor(tableName: string) {
    this.tableName = tableName;
  }

  // ---------------------------------------------------------------------------
  // Schema builders (used in migrations)
  // ---------------------------------------------------------------------------

  /** CREATE TABLE */
  createTable(): CreateTableBuilder<T> {
    return new CreateTableBuilder<T>(this.tableName);
  }

  /** ALTER TABLE */
  alterTable(): AlterTableBuilder<T> {
    return new AlterTableBuilder<T>(this.tableName);
  }

  /** DROP TABLE */
  dropTable(): DeleteTableBuilder<T> {
    return new DeleteTableBuilder<T>(this.tableName);
  }

  // ---------------------------------------------------------------------------
  // Query builders
  // ---------------------------------------------------------------------------

  /** INSERT one row */
  createQuery(): CreateBuilder<T> {
    return new CreateBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** SELECT from the table */
  fromQuery(): QueryBuilder<T> {
    return new QueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** SELECT from the table, with related tables loaded through `withOnly(...)` */
  fromWithBuilder(): QueryWithBuilder<T> {
    return new QueryWithBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** SELECT with INNER / LEFT JOINs */
  selectJoinQuery(): JoinableQueryBuilder<T> {
    return new JoinableQueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** INSERT several rows */
  insertQuery(): InsertBuilder<T> {
    return new InsertBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** UPDATE rows */
  updateQuery(): UpdateBuilder<T> {
    return new UpdateBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** INSERT ... ON CONFLICT DO UPDATE */
  upsetQuery(): UpsertQueryBuilder<T> {
    return new UpsertQueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds);
  }

  /** DELETE rows */
  deleteQuery(): DeleteQueryBuilder<T> {
    return new DeleteQueryBuilder<T>(this.tableName).withEncryptedIds(this.encryptedIds);
  }

  /** UPDATE ... FROM another table */
  updateSelectQuery(): UpdateSelectBuilder {
    return new UpdateSelectBuilder(this.tableName, this.encryptedColumns);
  }

  /** INSERT ... SELECT from another table */
  insertSelectQuery(): InsertSelectBuilder<T> {
    return new InsertSelectBuilder(this.tableName, this.encryptedColumns);
  }

  // ---------------------------------------------------------------------------
  // Shortcuts
  // ---------------------------------------------------------------------------

  /** Insert one row and return it. */
  async create(instance: T): Promise<T | null> {
    return await this.createQuery().values(instance).save<T>() as T | null;
  }

  /** Insert several rows and return them. */
  async insert(instances: T[]): Promise<T[]> {
    return await this.insertQuery().values(instances).save<T>() as T[];
  }

  /**
   * Insert several rows; on a conflict on `conflict` (which needs a unique
   * constraint), update the `doUpdateSet` columns instead. Returns the rows.
   */
  async upsert(instances: T[], conflict: ColumnNames<T>[], doUpdateSet: ColumnNames<T>[]): Promise<T[]> {
    return await this.upsetQuery()
      .values(instances)
      .conflictOn(...conflict)
      .doUpdateSet(...doUpdateSet)
      .save<T>();
  }

  /** The first row where `field` equals `value`, or null. Selects every column when `fieldsToSelect` is empty. */
  async find<K extends ColumnNames<T>>(field: K, value: ColumnType<T, K>, fieldsToSelect: ColumnNames<T>[] = []): Promise<T | null> {
    return await this.fromQuery()
      .select(...fieldsToSelect)
      .whereEquals(field, value)
      .find() as T | null;
  }

  /** Every row where `field` equals `value`. Selects every column when `fieldsToSelect` is empty. */
  async findWhere<K extends ColumnNames<T>>(field: K, value: ColumnType<T, K>, fieldsToSelect: ColumnNames<T>[] = []): Promise<T[]> {
    return await this.fromQuery()
      .select(...fieldsToSelect)
      .whereEquals(field, value)
      .get();
  }

  /** Every row of the table. Selects every column when `fieldsToSelect` is empty. */
  async getAll(fieldsToSelect: ColumnNames<T>[] = []): Promise<T[]> {
    return await this.fromQuery()
      .select(...fieldsToSelect)
      .get();
  }
}
