import { Command } from 'commander';
import { LakesCtlService } from './lakes/lakes-ctl.service';
import { describeFailure } from './lakes/tools/lakes-error';
import { lakesLogger } from './lakes/tools/lakes-logger';


export function lakesOrmCtl (lakesCtl : LakesCtlService){

const program = new Command();

program
  .name('lakesOrm')
  .description('Database migration tool')
  .version('1.0.0');


program
  .command('table')
  .description('Create, alter or delete table files')
  .option('-c, --create <name>', 'Create Table Files (TableClass & Migration)')
  .option('-a, --alter <name>', 'Create a Migration that changes the table with alterTable()')
  .option('-d, --delete <name>', 'Delete Table Files (TableClass & Migrations)')
  .action(async (options, command: Command) => {
    // nothing asked: say what can be asked, and fail
    if (!options.create && !options.alter && !options.delete) command.help({ error: true });

    if(options.create) await lakesCtl.createTableFiles(options.create) ;

    if(options.alter) await lakesCtl.alterTableFiles(options.alter);

    if(options.delete) await lakesCtl.deleteTableFiles(options.delete);

  });

program
  .command('migrate')
  .description('Run pending migrations')
  .option('-i, --init', 'Initialize migration system')
  .option('-s, --status', 'Show migration status')
  .option('-u, --up', 'Migrations to run')
  .option('-d, --down', 'Migrations to rollback')
  .action(async (options, command: Command) => {
    if (!options.init && !options.status && !options.up && !options.down) command.help({ error: true });

    if(options.init) await lakesCtl.migrationInit() ;

    if(options.status) await lakesCtl.migrationStatus();

    if(options.up) await lakesCtl.migrationUp();

    if(options.down) await lakesCtl.migrationDown();

  });


program
  .command('key')
  .description('Generate the APP_KEY of encrypted columns and ids')
  .option('-g, --generate', 'Generate an APP_KEY and write it in .env')
  .option('-f, --force', 'With -g: replace an APP_KEY that is already set')
  .option('-s, --show', 'Print a new APP_KEY without writing it')
  .action(async (options, command: Command) => {
    if (!options.generate && !options.show) command.help({ error: true });
    if (options.force && !options.generate) command.error('error: --force only goes with -g (--generate)');

    if(options.generate || options.show) await lakesCtl.generateAppKey({ force: options.force, show: options.show });

  });


program
  .command('database')
  .description('Configure the databases: write src/database/lakes/database-config.ts (write databases and read replicas)')
  .option('-c, --config', 'Write database-config.ts; each database given by host, port, username, password, database')
  .option('-u, --url', 'With -c: give each database by its URL instead')
  .option('-f, --force', 'With -c: replace a database-config.ts that is already there')
  .option('-r, --remove-replicas', 'With -c: remove the read replicas from database-config.ts (written without them when it is not there) and their variables from .env')
  .action(async (options, command: Command) => {
    if (!options.config) command.help({ error: true });

    await lakesCtl.createDatabaseConfig({ config: options.config, url: options.url, force: options.force, removeReplicas: options.removeReplicas });

  });


program.parseAsync().catch((error) => {
  lakesLogger().error(describeFailure(error));
  // exit now: after a failure the pool can still hold idle clients, which keep the process alive
  process.exit(1);
});

}