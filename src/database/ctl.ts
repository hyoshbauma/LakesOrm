import { Command } from 'commander';
import { LakesCtlService } from './lakes/ctl/lakes-ctl.service';
import { describeFailure } from './lakes/tools/lakes-error';
import { lakesLogger } from './lakes/tools/lakes-logger';


/**
 * The `lakes` CLI of a project: parses the command line and runs the command on `lakesCtl`. A project
 * calls it from its src/database/lakes/ctl.ts. Any failure is printed and exits with code 1.
 *
 *   lakesOrmCtl(new LakesServiceProvider().getLakesCtlOf());
 */
export function lakesOrmCtl (lakesCtl : LakesCtlService){

// the commands of the CLI
const program = new Command();

program
  .name('lakesOrm')
  .description('Database migration tool')
  .version('1.0.0');


program
  // table -c / -a / -d: the model, interface and migrations of a table
  .command('table')
  .description('Create, alter or delete table files')
  .option('-c, --create [name]', 'Create Table Files (TableClass & Migration)')
  .option('-s, --seed [name]', 'With -c: also a seed file that imports the new model and inserts into it (table -c -s User)')
  .option('-a, --alter <name>', 'Create a Migration that changes the table with alterTable()')
  .option('-d, --delete [name]', 'Delete Table Files (TableClass & Migrations); with -a <name>: only its alter migrations')
  .action(async (options, command: Command) => {
    // nothing asked: say what can be asked, and fail
    if (!options.create && !options.alter && !options.delete) command.help({ error: true });

    // table -d -a User: delete only the alter migrations of the table
    if (options.delete && options.alter) {
      if (options.delete !== true && options.delete !== options.alter) {
        command.error(`error: -d ${options.delete} -a ${options.alter} names two tables: run table -d -a ${options.alter} to delete the alter migrations of ${options.alter}`);
      }
      if (options.create) command.error('error: -c (--create) does not go with -d -a');
      await lakesCtl.deleteAlterFiles(options.alter);
      return;
    }
    if (options.delete === true) command.error('error: -d (--delete) needs a table name: table -d User, or table -d -a User for its alter migrations only');
    if (options.seed && !options.create) command.error('error: -s (--seed) only goes with -c (--create): table -c -s User');

    // table -c User, or table -c -s User with its seed: with -s, the name comes after it
    if (options.create) {
      if (options.seed !== undefined && (options.create !== true || typeof options.seed !== 'string')) {
        const name = [options.seed, options.create].find((value) => typeof value === 'string') ?? 'User';
        command.error(`error: with -s (--seed), the table name comes after it: table -c -s ${name}`);
      }
      const name = options.seed ?? options.create;
      if (typeof name !== 'string') command.error('error: -c (--create) needs a table name: table -c User, or table -c -s User for its seed too');
      await lakesCtl.createTableFiles(name, { seed: options.seed !== undefined });
    }

    if(options.alter) await lakesCtl.alterTableFiles(options.alter);

    if(options.delete) await lakesCtl.deleteTableFiles(options.delete);

  });

program
  // migrate -i / -s / -u / -d: the migration system
  .command('migrate')
  .description('Run pending migrations')
  .option('-i, --init', 'Initialize migration system')
  .option('-s, --status', 'Show migration status')
  .option('-u, --up', 'Migrations to run')
  .option('-d, --down', 'Migrations to rollback')
  .action(async (options, command: Command) => {
    if (!options.init && !options.status && !options.up && !options.down) command.help({ error: true });

    // several flags run in this order: init, status, up, down
    if(options.init) await lakesCtl.migrationInit() ;

    if(options.status) await lakesCtl.migrationStatus();

    if(options.up) await lakesCtl.migrationUp();

    if(options.down) await lakesCtl.migrationDown();

  });


program
  // seed -c / -r / -s / -d / -e: the seed files, the seed runner, and seeds of existing tables
  .command('seed')
  .description('Create, run, delete or export seeds: files in src/database/lakes/seed/ that write rows')
  .option('-c, --create <name>', 'Create a seed file (src/database/lakes/seed/<timestamp>_<name>.ts)')
  .option('-t, --table <name>', 'With -c: the seed inserts into this table\'s model')
  .option('-r, --run [name]', 'Run the seeds not run yet, oldest first (or only the one named)')
  .option('-a, --again', 'With -r: run seeds that already ran too')
  .option('-s, --status', 'Show the seeds run, pending, and changed since they ran')
  .option('-d, --delete <name>', 'Delete a seed file (the rows it wrote stay)')
  .option('-e, --export [tables]', 'Write a seed per table (<table>-data) with the rows it has now: the tables named (users,orders), or every table')
  .option('-l, --limit <rows>', 'With -e: at most this many rows per table')
  .action(async (options, command: Command) => {
    const actions = [options.create, options.run, options.status, options.delete, options.export].filter((value) => value !== undefined);
    if (actions.length === 0) command.help({ error: true });
    if (actions.length > 1) command.error('error: -c (--create), -r (--run), -s (--status), -d (--delete) and -e (--export) are separate commands: run one, then the other');
    if (options.limit !== undefined && options.export === undefined) command.error('error: --limit only goes with -e (--export)');
    if (options.table && options.create === undefined) command.error('error: --table only goes with -c (--create)');
    if (options.again && options.run === undefined) command.error('error: --again only goes with -r (--run)');

    if (options.create !== undefined) await lakesCtl.createSeedFile(options.create, { table: options.table });

    if (options.run !== undefined) await lakesCtl.seedRun({ only: options.run === true ? undefined : options.run, again: options.again });

    if (options.status) await lakesCtl.seedStatus();

    if (options.delete !== undefined) await lakesCtl.deleteSeedFile(options.delete);

    if (options.export !== undefined) {
      const tables = options.export === true ? undefined : String(options.export).split(',').map((table) => table.trim()).filter(Boolean);
      const limit = options.limit === undefined ? undefined : Number(options.limit);
      await lakesCtl.seedExportTables({ tables, limit });
    }

  });


program
  // key -g / -s: APP_KEY, the key of encrypted columns and ids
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
  // database -c / -i / -k: write database-config.ts, import an existing database, or check the connections
  .command('database')
  .description('Configure the databases: write src/database/lakes/database-config.ts (write databases and read replicas), import a database, or check the connections')
  .option('-c, --config', 'Write database-config.ts; each database given by host, port, username, password, database')
  .option('-u, --url', 'With -c: give each database by its URL instead')
  .option('-s, --sqlite', 'With -c: a SQLite database, one file (DATABASE_URL=./database.db); also when DB_DRIVER=sqlite or DATABASE_URL is a .db/.sqlite file in .env')
  .option('-f, --force', 'With -c: replace a database-config.ts that is already there')
  .option('-r, --remove-replicas', 'With -c: remove the read replicas from database-config.ts (written without them when it is not there) and their variables from .env')
  .option('-i, --import', 'Read the tables of the database and write their models and migrations (recorded as run)')
  .option('-t, --tables <names>', 'With -i: only these tables, separated by commas (users,orders)')
  .option('-k, --check', 'Check the database settings and connect to every write database and replica')
  .action(async (options, command: Command) => {
    if (!options.config && !options.import && !options.check) command.help({ error: true });
    if ([options.config, options.import, options.check].filter(Boolean).length > 1) {
      command.error('error: -c (--config), -i (--import) and -k (--check) are separate commands: run one, then the other');
    }
    if (options.tables && !options.import) command.error('error: --tables only goes with -i (--import)');
    if (options.sqlite && (options.url || options.removeReplicas)) {
      command.error('error: --sqlite writes one SQLite file: it takes no --url and has no replicas to remove');
    }

    if (options.check) {
      await lakesCtl.checkDatabases();
      return;
    }

    if (options.import) {
      const tables = options.tables ? String(options.tables).split(',').map((name: string) => name.trim()).filter(Boolean) : undefined;
      await lakesCtl.importDatabase({ tables });
      return;
    }

    await lakesCtl.createDatabaseConfig({ config: options.config, url: options.url, force: options.force, removeReplicas: options.removeReplicas, sqlite: options.sqlite });

  });


// run the command line
program.parseAsync().catch((error) => {
  lakesLogger().error(describeFailure(error));
  // exit now: after a failure the pool can still hold idle clients, which keep the process alive
  process.exit(1);
});

}