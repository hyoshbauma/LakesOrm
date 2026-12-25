
import { Injectable } from "../../../container";
import { LakesFilesService } from "./lakes-files.service";
import { MigrationService } from "./migration.service";
import { lakesLogger } from "./tools/lakes-logger";
import { LakesKey } from "./tools/lakes-key";
import { DatabaseConfigTemplate } from "./templates/database-config.template";
import { LakesEnv } from "./tools/lakes-env";

@Injectable()
export class LakesCtlService 
{
    constructor( 
        protected migrationService : MigrationService,
        protected lakesFilesService:  LakesFilesService,
        protected lakesKey: LakesKey = new LakesKey(),
        protected databaseConfigTemplate: DatabaseConfigTemplate = new DatabaseConfigTemplate(),
        protected lakesEnv: LakesEnv = new LakesEnv(),
    ){}

    /**
     * `lakes database --config`: writes src/database/lakes/database-config.ts (next to ctl.ts) with the
     * write databases and the read replicas, each given by host, port, username, password and database;
     * with `url`, by URL. `force` replaces a file that is already there. Then adds the variables it
     * reads to .env (the write database filled from DATABASE_URL), keeping the ones already set.
     */
    async createDatabaseConfig(options: { config?: boolean; url?: boolean; force?: boolean } = {}){
        if (!options.config) return;

        const style = options.url ? 'url' : 'host';
        const written = await this.databaseConfigTemplate.writeConfig({ force: options.force, style });
        lakesLogger().info(`${written.path} ${written.replaced ? 'replaced' : 'created'}: writes go to its writes, SELECT queries to its replicas`);

        const values = this.databaseConfigTemplate.envValues(style);
        const env = await this.lakesEnv.addMissing(values);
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

        const replica = style === 'url' ? 'DATABASE_READ_URL' : 'DB_READ_HOST, DB_READ_USERNAME, DB_READ_PASSWORD, DB_READ_DATABASE';
        lakesLogger().info(`Fill ${replica} in .env for the read replica: while ${style === 'url' ? 'it is' : 'they are'} empty, every query goes to the write database`);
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

    async migrationInit(){
        await this.withMigrations(async () => {
            await this.migrationService.initialize();
            lakesLogger().info('Migration system initialized');
        });
    }

    async migrationStatus()
    {
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const status = await this.migrationService.status();

            lakesLogger().info('\nExecuted migrations:');
            status.executed.forEach((name) => lakesLogger().info(`  [x] ${name}`));

            lakesLogger().info('\nPending migrations:');
            status.pending.forEach((name) => lakesLogger().info(`  [ ] ${name}`));
        });
    }

    async migrationUp(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const results = await this.migrationService.up(options);

            lakesLogger().info('\nMigration summary:');
            results.forEach((r) => {
                lakesLogger().info(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration}ms)`);
            });
        });
    }

    async migrationDown(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const results = await this.migrationService.down(options);

            lakesLogger().info('\nRollback summary:');
            results.forEach((r) => {
                lakesLogger().info(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration}ms)`);
            });
        });
    }

    // runs a migration command and closes the pool afterwards, also when the command fails;
    // a failure to close is not reported over the command's own error
    private async withMigrations(command: () => Promise<void>): Promise<void> {
        try {
            await command();
        } finally {
            await this.migrationService.close().catch((error) => {
                lakesLogger().error('LakesORM: closing the connection pool failed', error);
            });
        }
    }

    async createTableFiles(tableName :string)
    {
        // create the table files
        await this.lakesFilesService.createTableFiles(tableName);

    }

    async deleteTableFiles(tableName :string)
    {
        // create the table files
        await this.lakesFilesService.deleteTableFiles(tableName);

    }
}
