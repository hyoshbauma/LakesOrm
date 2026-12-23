
export const databasePath = './src/database';

export const databaseDataPath = databasePath +'/data';

export const lakesPath = databasePath + '/lakes';

export const lakesInterfacesPath = `${lakesPath}/interfaces`;

export const lakesTablePath = `${lakesPath}/tables`;

export const lakesTableMigrationPath = `${lakesPath}`;

export const schemaPath = lakesInterfacesPath +'/schema.ts'

// the project's environment file, where `lakes key -g` writes APP_KEY
export const envPath = './.env';
