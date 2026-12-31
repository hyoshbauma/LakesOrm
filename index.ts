
// index.ts: the only public entry point of the package; anything a project imports from "lakesorm" is exported here.
// decorator metadata, needed by @Injectable() and the container
import "reflect-metadata";
// the container and its decorators
export * from "./container.ts";


// the CLI
export * from './src/database/ctl.ts';
// transactions, migrations and models
export * from './src/database/lakes/builder/query-transaction.ts';
export * from './src/database/lakes/abstracts/migration.ts';
export * from './src/database/lakes/abstracts/seed.ts';
export type { SeedContext } from './src/database/lakes/interfaces/seed.ts';
export * from './src/database/lakes/models/model.ts';
// the shapes of the driver, the schema and the relations
export * from './src/database/lakes/interfaces/driver.ts';
export * from './src/database/lakes/interfaces/structure.ts';
export * from './src/database/lakes/interfaces/belongto.ts';
// tools: ids, errors, encryption, hashing and logging
export * from './src/database/lakes/tools/tools.service.ts';
export * from './src/database/lakes/tools/uuid.ts';
export * from './src/database/lakes/tools/lakes-error.ts';
export { LakesCrypto } from './src/database/lakes/tools/lakes-crypto.ts';
export type { HashOptions } from './src/database/lakes/interfaces/encryption.ts';
export type { LockMode, LockOptions, RelationLockOptions } from './src/database/lakes/interfaces/lock.ts';
export * from './src/database/lakes/tools/lakes-logger.ts';
// the services of the CLI
export * from './src/database/lakes/lakes.provider.ts';
export * from './src/database/lakes/ctl/lakes-ctl.service.ts';
// query values and column types
export { ColumnRef, column } from './src/database/lakes/abstracts/builder-core.ts';
export type { UpdateValues, DataType } from './src/database/lakes/types/type-db.ts';
export { sqlType } from './src/database/lakes/builder/query-schema.ts';
// DB: tables without a model, raw queries, transactions
export * from './src/database/lakes/models/table.ts';
// connections, pools and the database configuration
export { LakesPool, defineDatabaseConfig } from './src/database/lakes/pools/lakes-pool.ts';
export * from './src/database/lakes/interfaces/pool.ts';
// the public interfaces
export * from './src/database/lakes/interfaces/model.ts';
export * from './src/database/lakes/interfaces/logger.ts';
export * from './src/database/lakes/interfaces/app-key.ts';
export * from './src/database/lakes/interfaces/database-config.ts';
export * from './src/database/lakes/interfaces/env.ts';
export type { JoinUpdate } from './src/database/lakes/builder/query-joins.ts';