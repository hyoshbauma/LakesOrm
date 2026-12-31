
import { Injectable } from "../../../../container";
import { LakesFilesService } from "../lakes-files.service";
import { MigrationCtl } from "./migration";
import { lakesLogger } from "../tools/lakes-logger";
import { DatabaseKeyCtl } from "./database-key";
import { DatabaseConfigTemplate } from "../templates/database-config.template";
import { EnvTemplate } from "../templates/env.template";
import { LakesIntrospector } from "../tools/lakes-introspector";
import { ImportTemplate } from "../templates/import.template";
import type { ImportOptions } from "../interfaces/introspection";
import { LakesPoolCheckCtl } from "./lakes-pool-check";
import { SeedCtl } from "./seed";
import { SeedTemplate } from "../templates/seed.template";
import { naming } from "../hydrator/lakes-naming";
import { SeedExportCtl } from "./seed-export";
import type { SeedExport, SeedExportOptions, SeedResult, SeedRunOptions } from "../interfaces/seed";
import type { CheckResult } from "../interfaces/check";
import { LakesPool } from "../pools/lakes-pool";
import { SQLITE_MEMORY, isSqliteFile } from "../pools/sqlite-path";
import { ConfigurationError } from "../tools/lakes-error";
import { mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * What the CLI (src/database/ctl.ts) calls: one method per command (table, migrate, key, database),
 * each printing its result through lakesLogger().
 */
@Injectable()
export class LakesCtlService 
{
    /** The container injects the migration runner and the files service; the others default to new instances (tests pass fakes). */
    constructor( 
        protected migrationCtl : MigrationCtl,
        protected lakesFilesService:  LakesFilesService,
        protected lakesKey: DatabaseKeyCtl = new DatabaseKeyCtl(),
        protected databaseConfigTemplate: DatabaseConfigTemplate = new DatabaseConfigTemplate(),
        protected envTemplate: EnvTemplate = new EnvTemplate(),
        protected introspector: LakesIntrospector = new LakesIntrospector(),
        protected lakesCheck: LakesPoolCheckCtl = new LakesPoolCheckCtl(),
        protected seedCtl: SeedCtl = new SeedCtl(),
        protected seedTemplate: SeedTemplate = new SeedTemplate(),
        protected seedExport: SeedExportCtl = new SeedExportCtl(),
    ){}

    /**
     * `lakes seed -c <name> [-t <table>]`: writes src/database/lakes/seed/<timestamp>_<name>.ts, with run() to
     * fill in; with `table` (a table whose model file is there), run() inserts into its model.
     */
    async createSeedFile(name: string, options: { table?: string } = {}): Promise<string> {
        const table = options.table ? await this.lakesFilesService.seedTable(options.table) : undefined;
        return this.seedTemplate.createFile(name, table);
    }

    /**
     * `lakes seed -e [tables] [--limit n]`: a seed per table (`<table>-data`) holding the rows it has now, as they are
     * stored, in the order the seeds must run; prints each table, and the tables without rows.
     */
    async seedExportTables(options: SeedExportOptions = {}): Promise<SeedExport[]> {
        let results: SeedExport[] = [];
        await this.withMigrations(async () => {
            results = await this.seedExport.run(options);
            const empty = results.filter((r) => r.seed === undefined).map((r) => r.table);
            const written = results.filter((r) => r.seed !== undefined);
            lakesLogger().info(`\n${written.length} seed${written.length === 1 ? '' : 's'} written, run in this order by bun lakes seed -r:`);
            written.forEach((r) => lakesLogger().info(`  ${r.seed} (${r.rows} row${r.rows === 1 ? '' : 's'})`));
            if (empty.length) lakesLogger().info(`No rows, no seed: ${empty.join(', ')}`);
            if (written.length) lakesLogger().info('Encrypted columns stay encrypted in the files: running them needs the same APP_KEY.');
        });
        return results;
    }

    /** `lakes seed -d <name>`: deletes the seed file; the rows it wrote stay. */
    async deleteSeedFile(name: string): Promise<string> {
        return this.seedTemplate.deleteFile(name);
    }

    /**
     * `lakes seed -r [name] [--again]`: runs the seeds not run yet (`only`: that one; `again`: those that ran
     * too), each in a transaction, and prints each result.
     */
    async seedRun(options: SeedRunOptions = {}): Promise<SeedResult[]> {
        let results: SeedResult[] = [];
        await this.withMigrations(async () => {
            results = await this.seedCtl.run(options);

            if (results.length === 0) {
                lakesLogger().info('No seed to run (bun lakes seed -c <name> makes one)');
                return;
            }

            lakesLogger().info('\nSeed summary:');
            if (results.some((r) => r.reason === 'not for production')) {
                lakesLogger().info('LAKES_ENV is production: only the seeds with production = true run');
            }
            results.forEach((r) => {
                const status = r.status === 'success' ? 'OK' : r.status === 'skipped' ? 'SKIP' : 'FAIL';
                const detail = r.status === 'skipped' ? (r.reason ?? 'skipped') : `${r.duration} ms`;
                lakesLogger().info(`  ${status} ${r.name} (${detail})`);
            });
        });
        return results;
    }

    /** `lakes seed -s`: prints the seeds run, the pending ones, those changed since they ran and those whose file is gone. */
    async seedStatus(): Promise<void> {
        await this.withMigrations(async () => {
            const status = await this.seedCtl.status();

            lakesLogger().info('\nSeeds run:');
            status.executed.forEach((name) => lakesLogger().info(`  [x] ${name}${status.changed.includes(name) ? ' (changed since it ran: seed -r --again runs it again)' : ''}`));

            lakesLogger().info('\nPending seeds:');
            status.pending.forEach((name) => lakesLogger().info(`  [ ] ${name}`));

            if (status.missing.length) {
                lakesLogger().info('\nRun, but their file is gone:');
                status.missing.forEach((name) => lakesLogger().info(`  [?] ${name}`));
            }
        });
    }

    /**
     * `lakes database --check`: checks database-config.ts (or DATABASE_URL), DB_DRIVER, CONNECTION_LIMIT,
     * CONNECTION_WAIT_TIME, SSL_MODE, SSL_PATH and APP_KEY, connects once to every write database and replica, and prints one
     * line for each; a ConfigurationError at the end when something fails.
     */
    async checkDatabases(): Promise<CheckResult[]> {
        return this.lakesCheck.run();
    }

    /**
     * `lakes database --import`: reads the tables of the database (its public schema) and writes, for each
     * table the project doesn't have (no model file of that name), its model and a migration that creates it as it is; then records
     * those migrations as run, since their tables are already there. `tables` keeps only the ones named.
     */
    async importDatabase(options: ImportOptions = {}){
        if (LakesPool.driver() === 'sqlite') {
            throw new ConfigurationError('LakesORM: database --import reads the catalog of a PostgreSQL database; importing a SQLite database is not supported yet');
        }
        await this.withMigrations(async () => {
            const schema = await this.introspector.readSchema();
            const plan = await this.lakesFilesService.importDatabase(schema, options);

            for (const { table, reason } of plan.skipped) lakesLogger().info(` - ${table} left out: ${reason}`);
            for (const warning of plan.warnings) lakesLogger().warn(`LakesORM: ${warning}`);

            if (plan.tables.length === 0) {
                lakesLogger().info('No table to import');
                return;
            }

            await this.migrationCtl.initialize();
            const names = plan.tables.map((table) => ImportTemplate.migrationName(table));
            const recorded = await this.migrationCtl.markExecuted(names);

            lakesLogger().info(`\n${plan.tables.length} table(s) imported; ${recorded.length} migration(s) recorded as run in this database (on a new database, bun lakes migrate -u creates the tables)`);
        });
    }

    /**
     * `lakes database --config`: writes src/database/lakes/database-config.ts (next to ctl.ts) with the
     * write databases and the read replicas, each given by host, port, username, password and database;
     * with `url`, by URL. `force` replaces a file that is already there. Then adds the variables it
     * reads to .env (the write database filled from DATABASE_URL), keeping the ones already set.
     * `removeReplicas` empties the replicas of the file that is there (the rest of it kept as it is),
     * or writes one without replicas (no file, or `force`), then removes the replica variables from .env.
     */
    async createDatabaseConfig(options: { config?: boolean; url?: boolean; force?: boolean; removeReplicas?: boolean; sqlite?: boolean } = {}){
        if (!options.config) return;

        // SQLite: asked with --sqlite, or the project's .env already says so
        if (options.sqlite || process.env.DB_DRIVER === 'sqlite' || isSqliteFile(process.env.DATABASE_URL)) {
            if (options.url || options.removeReplicas) {
                throw new ConfigurationError(
                    `LakesORM: this project uses SQLite (${options.sqlite ? '--sqlite' : 'DB_DRIVER=sqlite or a SQLite file as DATABASE_URL in .env'}): `
                    + `its config is one file, with no --url and no replicas to remove`
                );
            }
            await this.createSqliteConfig(Boolean(options.force));
            return;
        }

        const replicas = !options.removeReplicas;
        // --remove-replicas on a file that is there: edit it in place, keeping the rest
        if (!replicas && !options.force) {
            const edited = await this.databaseConfigTemplate.removeReplicas();
            if (edited.found) {
                lakesLogger().info(edited.removed
                    ? `${edited.path} updated: replicas removed, every query goes to the write database`
                    : `${edited.path}: no replicas to remove`);
                await this.removeReplicaVariables(edited.variables, edited.used);
                return;
            }
        }

        const style = options.url ? 'url' : 'host';
        const written = await this.databaseConfigTemplate.writeConfig({ force: options.force, style, replicas });
        lakesLogger().info(`${written.path} ${written.replaced ? 'replaced' : 'created'}: `
            + (replicas ? 'writes go to its writes, SELECT queries to its replicas' : 'no replicas, every query goes to its write database'));

        // the variables the new file reads, added to .env when not set
        const values = this.databaseConfigTemplate.envValues(style, undefined, { replicas });
        const env = await this.envTemplate.addMissing(values);
        if (env.added.length > 0) {
            const fromUrl = ['DB_HOST', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE'];
            const filled = values.filter(([name, value]) => env.added.includes(name) && value !== '' && fromUrl.includes(name));
            const from = filled.length > 0 ? ` (${filled.map(([name]) => name).join(', ')} filled from DATABASE_URL)` : '';
            lakesLogger().info(`${env.path} ${env.created ? 'created' : 'updated'}: added ${env.added.join(', ')}${from}`);
        }
        if (env.kept.length > 0) lakesLogger().info(`${env.path}: kept ${env.kept.join(', ')}, already set`);

        // the write database is required: say so now when its variables are empty, not at the first query
        const value = (name: string) => env.added.includes(name) ? values.find(([variable]) => variable === name)?.[1] ?? '' : process.env[name] ?? '';
        const required = style === 'url' ? ['DATABASE_URL'] : ['DB_HOST', 'DB_USERNAME', 'DB_DATABASE'];
        const empty = required.filter((name) => value(name).trim() === '');
        if (empty.length > 0) {
            lakesLogger().warn(
                `LakesORM: the write database of ${written.path} is empty: set ${empty.join(', ')} in .env. `
                + `Until then, every query fails with a ConfigurationError`
            );
        }

        if (!replicas) {
            await this.removeReplicaVariables([], values.map(([name]) => name));
            return;
        }

        const replica = style === 'url' ? 'DATABASE_READ_URL' : 'DB_READ_HOST, DB_READ_USERNAME, DB_READ_PASSWORD, DB_READ_DATABASE';
        lakesLogger().info(`Fill ${replica} in .env for the read replica: while ${style === 'url' ? 'it is' : 'they are'} empty, every query goes to the write database`);
    }

    // database-config.ts of a SQLite project ({ url: process.env.DATABASE_URL }, the file's path), the variables it reads added to .env,
    // and the folder of the file made, so that the first migration can make the file
    private async createSqliteConfig(force: boolean) {
        const written = await this.databaseConfigTemplate.writeConfig({ force, style: 'sqlite' });
        lakesLogger().info(`${written.path} ${written.replaced ? 'replaced' : 'created'}: every query goes to the SQLite file of DATABASE_URL`);

        const values = this.databaseConfigTemplate.envValues('sqlite');
        const env = await this.envTemplate.addMissing(values);
        if (env.added.length > 0) lakesLogger().info(`${env.path} ${env.created ? 'created' : 'updated'}: added ${env.added.join(', ')}`);
        if (env.kept.length > 0) lakesLogger().info(`${env.path}: kept ${env.kept.join(', ')}, already set`);

        const value = (name: string) => env.added.includes(name) ? values.find(([variable]) => variable === name)?.[1] ?? '' : process.env[name] ?? '';
        const driver = value('DB_DRIVER').trim();
        if (driver !== 'sqlite') {
            lakesLogger().warn(`LakesORM: DB_DRIVER is '${driver}' in .env: set DB_DRIVER=sqlite to use the SQLite file`);
        }

        const file = DatabaseConfigTemplate.sqliteFile(value('DATABASE_URL'));
        if (file === undefined) {
            lakesLogger().warn(`LakesORM: DATABASE_URL in .env is not a SQLite file: set DATABASE_URL=${DatabaseConfigTemplate.SQLITE_FILE}. Until then, every query fails with a ConfigurationError`);
        } else if (file !== SQLITE_MEMORY) {
            await mkdir(path.dirname(path.resolve(process.cwd(), file)), { recursive: true });
        }
    }

    /**
     * `--remove-replicas`: removes from .env the replica variables (DB_READ_*, DATABASE_READ_URL*) and the
     * other ones `variables` names (read by the removed replicas), except those database-config.ts still reads (`used`).
     */
    private async removeReplicaVariables(variables: string[], used: string[]) {
        const env = await this.envTemplate.remove((name) =>
            (DatabaseConfigTemplate.isReplicaVariable(name) || variables.includes(name)) && !used.includes(name));
        lakesLogger().info(env.removed.length > 0
            ? `${env.path} updated: removed ${env.removed.join(', ')}. Restart the application to use the new configuration`
            : `${env.path}: no replica variables to remove`);
    }

    /**
     * `lakes key -g`: a new APP_KEY written in .env (the key itself is not printed);
     * `--force` replaces one that is already set; `lakes key -s` prints a new key and writes nothing.
     */
    async generateAppKey(options: { force?: boolean; show?: boolean } = {}){
        if (options.show) {
            lakesLogger().info(this.lakesKey.generate());
            return;
        }

        const written = await this.lakesKey.writeToEnv({ force: options.force });
        const action = written.created ? 'created with a new APP_KEY'
            : written.replaced ? 'updated: APP_KEY replaced'
            : 'updated with a new APP_KEY';
        lakesLogger().info(`${written.path} ${action}`);
        if (written.replaced) {
            lakesLogger().warn('LakesORM: values encrypted with the previous APP_KEY can no longer be read');
        }
    }

    /** `lakes migrate -i`: creates the migrations table, when it is not there yet. */
    async migrationInit(){
        await this.withMigrations(async () => {
            await this.migrationCtl.initialize();
            lakesLogger().info('Migration system initialized');
        });
    }

    /** `lakes migrate -s`: prints the migrations already run and the pending ones. */
    async migrationStatus()
    {
        await this.withMigrations(async () => {
            await this.migrationCtl.initialize();

            const status = await this.migrationCtl.status();

            lakesLogger().info('\nExecuted migrations:');
            status.executed.forEach((name) => lakesLogger().info(`  [x] ${name}`));

            lakesLogger().info('\nPending migrations:');
            status.pending.forEach((name) => lakesLogger().info(`  [ ] ${name}`));
        });
    }

    /** `lakes migrate -u`: runs the pending migrations (`steps`: only that many) and prints each result. */
    async migrationUp(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationCtl.initialize();

            const results = await this.migrationCtl.up(options);

            lakesLogger().info('\nMigration summary:');
            results.forEach((r) => {
                lakesLogger().info(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration} ms)`);
            });
        });
    }

    /** `lakes migrate -d`: rolls back the last migrations run (`steps` of them) and prints each result. */
    async migrationDown(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationCtl.initialize();

            const results = await this.migrationCtl.down(options);

            lakesLogger().info('\nRollback summary:');
            results.forEach((r) => {
                lakesLogger().info(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration} ms)`);
            });
        });
    }

    // runs a migration command and closes the pool afterwards, also when the command fails;
    // a failure to close is not reported over the command's own error
    private async withMigrations(command: () => Promise<void>): Promise<void> {
        try {
            await command();
        } finally {
            await this.migrationCtl.close().catch((error) => {
                lakesLogger().error('LakesORM: closing the connection pool failed', error);
            });
        }
    }

    /**
     * `lakes table -c <name> [-s]`: the model, interface and create migration of a new table; with `seed`, also a seed
     * named after the table (OrderItem: order-item) that imports the model and inserts into it. The seed name is
     * checked first: a seed of that name already there stops it before any file is written.
     */
    async createTableFiles(tableName :string, options: { seed?: boolean } = {})
    {
        const seedName = options.seed ? await this.seedTemplate.freeName(naming.toTableKey(tableName)) : undefined;

        // create the table files
        await this.lakesFilesService.createTableFiles(tableName);

        if (seedName) await this.createSeedFile(seedName, { table: tableName });
    }

    /** `lakes table -a`: a new migration that changes the table. */
    async alterTableFiles(tableName :string)
    {
        // a migration that changes the table with alterTable()
        await this.lakesFilesService.alterTableFiles(tableName);
    }

    /** `lakes table -d -a`: deletes the alter migrations of the table. */
    async deleteAlterFiles(tableName :string)
    {
        // table -d -a: the alter migrations of the table, not its model nor its create migration
        await this.lakesFilesService.deleteAlterFiles(tableName);
    }

    /** `lakes table -d`: deletes the files of the table (model, interface, migrations). */
    async deleteTableFiles(tableName :string)
    {
        // delete the table files
        await this.lakesFilesService.deleteTableFiles(tableName);

    }
}
