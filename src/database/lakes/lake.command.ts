
import { Injectable } from "../../../container";
import { LakesFilesService } from "./lakesFiles.service";
import { MigrationService } from "./migration.service";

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
            console.log('Migration system initialized');
        });
    }

    async migrationStatus()
    {
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const status = await this.migrationService.status();

            console.log('\nExecuted migrations:');
            status.executed.forEach((name) => console.log(`  [x] ${name}`));

            console.log('\nPending migrations:');
            status.pending.forEach((name) => console.log(`  [ ] ${name}`));
        });
    }

    async migrationUp(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const results = await this.migrationService.up(options);

            console.log('\nMigration summary:');
            results.forEach((r) => {
                console.log(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration}ms)`);
            });
        });
    }

    async migrationDown(options: { steps?: number } = {}){
        await this.withMigrations(async () => {
            await this.migrationService.initialize();

            const results = await this.migrationService.down(options);

            console.log('\nRollback summary:');
            results.forEach((r) => {
                console.log(`  ${r.status === 'success' ? 'OK' : 'FAIL'} ${r.name} (${r.duration}ms)`);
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
                console.error('LakesORM: closing the connection pool failed', error);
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
        await this.lakesFilesService.deteleTableFiles(tableName);

    }
}
