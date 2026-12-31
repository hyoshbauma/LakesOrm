// files-location.ts
//
// Where the CLI and the migration runner read and write in the project, relative to its folder (process.cwd()).

// the project's database folder
export const databasePath = './src/database';

// the project's data folder: the default SQLite file (DATABASE_URL=./src/database/data/database.sqlite)
export const databaseDataPath = databasePath +'/data';

// the folder of the generated code: tables, migrations, interfaces, ctl.ts, database-config.ts
export const lakesPath = databasePath + '/lakes';

// the generated interfaces, schema.ts among them
export const lakesInterfacesPath = `${lakesPath}/interfaces`;

// the generated models, one per table
export const lakesTablePath = `${lakesPath}/tables`;

// the folder that holds the migration folder
export const lakesTableMigrationPath = `${lakesPath}`;

// the seed files, which `lakes seed -r` runs in order
export const lakesSeedPath = `${lakesPath}/seed`;

// the generated DatabaseSchema interface, which names every table
export const schemaPath = lakesInterfacesPath +'/schema.ts'

// the project's environment file, where `lakes key -g` writes APP_KEY
export const envPath = './.env';

// the project's database configuration (write databases and read replicas), next to ctl.ts: written by `lakes database --config`
export const databaseConfigPath = `${lakesPath}/database-config.ts`;
