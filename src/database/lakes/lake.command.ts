
import { Injectable } from "../../../container";
import { LakesFilesService } from "./lakesFiles.service";
import { MigrationService } from "./migration.service";
import { lakesLogger } from "./logger";

@Injectable()
export class LakesCtlFacade 
{
    constructor( 
        protected migrationService : MigrationService,
        protected lakesFilesService:  LakesFilesService
    ){}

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
