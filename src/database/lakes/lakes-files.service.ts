// lakes-files.service.ts: the files of the tables (models, migrations, database.json, schema.ts) the CLI writes and deletes
import { Injectable } from "../../../container";
import { TableTemplate } from "./templates/table.template";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationTemplate } from "./templates/migration.template";
import { databaseDataPath, schemaPath } from "./tools/files-location";
import type {  DatabaseJson, TableSchema } from "./interfaces/structure";
import { LakesError } from "./tools/lakes-error";
import { ImportTemplate } from "./templates/import.template";
import type { DbSchema, ImportOptions, ImportPlan } from "./interfaces/introspection";
import { lakesTablePath } from "./tools/files-location";
import { lakesLogger } from "./tools/lakes-logger";
import { naming } from "./hydrator/lakes-naming";

// database.json: the tables made with the CLI, their migration times and alter migrations
const structure = databaseDataPath + '/database.json';


/**
 * What `lakes table` and `lakes database -i` do to the project's files: writes and deletes the model and
 * migrations of a table, keeps database.json in step, and rewrites schema.ts (the DatabaseSchema interface).
 */
@Injectable()
export class LakesFilesService 
{
    // Accepts dependencies through constructor injection
    constructor(
        private toolService: ToolLakesService,
        private tableTemplate: TableTemplate,  
        private migrationTemplate : MigrationTemplate,
        private importTemplate: ImportTemplate) {}

    
    // the names of a new table: the SQL name, the class name and a migration time
    private tableNamesFactory(name :string) : TableSchema{
        
        // camelCase key (orderItem), its class (OrderItem); the SQL table is naming.toTableName(key): order_items
        const tableName = naming.toTableKey(name);
        const tableClass:string = this.toolService.capitalizeFirstLetter(tableName);
    
        const timestamp: string = this.toolService.migrationTimestamp();
        
        const tableNames: TableSchema = {name: tableName,  class:tableClass, migration: timestamp }
        
        return tableNames;
    }

    /** database.json, made (empty) when it is not there yet. */
    private async getDbJsonSchema ()
    {

        const file = Bun.file(structure);

        // Check if the file exists (returns a Promise<boolean>)
        const fileExists = await file.exists(); 

        // create file if it doesn't exist
        if (!fileExists)
        {  
            // set the structure
            await this.updateDbSchema({ name : 'lakes', tables: [], tableCount : 0 , migration : [] });

            return await this.readJson(structure);
        }

        return await this.readJson(structure);
    }

    // database.json, or an error that names it when it is not valid JSON
    private async readJson(path: string)
    {
        try {
            return await Bun.file(path).json();
        } catch (error) {
            throw new LakesError(`${path} is not valid JSON: ${(error as Error).message}. Fix the file, or restore it from version control`, { cause: error });
        }
    }

    // rewrites schema.ts from the tables of database.json
    private async generatreSchemaFile()
    {

        const tables = await this.databaseTables();

        const interfaces = this.databaseInterface(tables);
        
        return await Bun.write(schemaPath, interfaces);
    }


    // saves database.json, then rewrites schema.ts to match
    private async updateDbSchema (db: DatabaseJson)
    {
        // database.json, indented with 2 spaces
        await Bun.write(structure, JSON.stringify(db, null, 2));

        // regenerate the schema
        await this.generatreSchemaFile();
    }


    // the content of schema.ts: an import of each model and the DatabaseSchema interface that lists them
    private databaseInterface(tables : TableSchema[]): string
    {
        // import the files
        let importBuilder = '';

        // tables String schema
        let tableStringBuilder: string = '\n// This enables type-safe table selection \nexport interface DatabaseSchema {';

        // looping in the tables
        for (let index = 0; index < tables.length; index++) {
            let table : TableSchema | undefined = tables[index];

            // import the table class files
            importBuilder = importBuilder + `\nimport type { ${table?.class} } from "../tables/${naming.toFileName(table?.name ?? '')}";`;

            // add the table class in the interface
            tableStringBuilder = tableStringBuilder + '\n'+ '  '+ table?.name+ ' : ' + table?.class + ';';
            
        }

        // closing the interface
        tableStringBuilder = tableStringBuilder + '\n'+ '}';

        tableStringBuilder = tableStringBuilder + '\n'+ '\n' + `
        
// Helper type to extract column names from a table
// keyof User returns 'id' | 'email' | 'name' | 'created_at' | 'is_active'
export type ColumnNames<T> = keyof T & string;

// Helper type to get the value type of a specific column
export type ColumnType<T, K extends keyof T> = T[K];

`;


        const schema: string = importBuilder +'\n'+ tableStringBuilder;

        return schema;

    }

    /** The tables listed in database.json. */
    protected async databaseTables(): Promise<TableSchema[]>
    {

        // database
        const database: DatabaseJson = await this.getDbJsonSchema();

        // tables schema
        let tables: TableSchema[] = database.tables;

        return tables;
    }

    // the table of database.json with this name (OrderItem, orderItem and order_item are the same table), or null
    private async getDatabaseTable(tableName : string): Promise<TableSchema | null>
    {
        const tables: TableSchema[] = await this.databaseTables();

        // the caller reports a missing table
        return tables.find(table => table.name === naming.toTableKey(tableName)) ?? null;
    }


    // whether database.json already lists a table with this name (OrderItem, orderItem and order_item are the same table)
    private ifTableExist(tableName : string, database : DatabaseJson ): boolean
    {

        let tables = database.tables;

        // the caller reports a table already created
        return tables.some(table => table.name === naming.toTableKey(tableName));
    }


    // adds a table to database.json; an error when one with that name is there
    private async addTableJson(tableSchema: TableSchema  )
    {

        // get the database
        const database: DatabaseJson = await this.getDbJsonSchema();

        // check if the table exist
        if(this.ifTableExist(tableSchema.name, database)) throw new LakesError(`table ${tableSchema.name} already exists in database.json; choose another name, or delete it first (bun lakes table -d ${tableSchema.name})`);

        // push new table
        database.tables.push(tableSchema);

        // adjust the count
        database.tableCount = database.tables.length; 
        
        // update database
        await this.updateDbSchema(database);
    }

    // removes a table from database.json
    private async deleteTableJson(tableName : string )
    {

        // get the database
        const database: DatabaseJson = await this.getDbJsonSchema();


        database.tables = database.tables.filter((element) => {
            // Return true to keep the element, false to discard it
            return element.name != naming.toTableKey(tableName)
            });

        // adjust the count
        database.tableCount = database.tables.length; 

        // update database
        await this.updateDbSchema(database);
    }


    /**
     * `lakes table -c <name>`: the model, the interface and the create migration of a new table, and the
     * table added to database.json. The name must start with a letter, then letters, digits or _.
     */
    public async createTableFiles(tableName : string): Promise<void>
    {
        
        // the name becomes an interface, a class, file names and a table: letters, digits and _ only
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(tableName)) {
            throw new LakesError(`"${tableName}" is not a valid table name: start with a letter, then use letters, digits or _ (orderItem, order_item)`);
        }

        // factory of the table name
        let tableSchema: TableSchema = this.tableNamesFactory(tableName);

        // migrations run in the order of their times: two tables made in the same second would run in the
        // order of their names, so the second one waits for the next second
        const used = new Set((await this.databaseTables()).map((table) => table.migration));
        while (used.has(tableSchema.migration)) {
            await Bun.sleep(200);
            tableSchema = this.tableNamesFactory(tableName);
        }

        // add the table to the JSON Database
        await this.addTableJson(tableSchema);

        // create a table Class file
        await this.tableTemplate.createFile(tableSchema);

        // create a table Migration file
        await this.migrationTemplate.createFile(tableSchema);

    }


    /**
     * The table of database.json that `seed -c <name> -t <table>` writes into (OrderItem, orderItem and
     * order_item are the same table); one that `table -c` did not make is a `LakesError`.
     */
    public async seedTable(tableName: string): Promise<TableSchema>
    {
        const table: TableSchema | null = await this.getDatabaseTable(tableName);
        if (!table) {
            throw new LakesError(`no table named ${tableName} in database.json; create it first (bun lakes table -c ${tableName}), or leave out -t`);
        }
        return table;
    }

    /**
     * `lakes table -a <name>`: a new migration that changes the table with alterTable(); the table must have
     * been made with `table -c`. Its timestamp is kept in database.json so that `table -d` deletes the file too.
     */
    public async alterTableFiles(tableName : string): Promise<string>
    {
        const table: TableSchema | null = await this.getDatabaseTable(tableName);

        if (!table) {
            throw new LakesError(`no table named ${tableName} in database.json; create it first (bun lakes table -c ${tableName})`);
        }

        // a migration time no other migration has: in the same second, wait for the next one
        const used = new Set((await this.databaseTables()).flatMap((t) => [t.migration, ...(t.alterations ?? [])]));
        let timestamp = this.tableNamesFactory(tableName).migration;
        while (used.has(timestamp)) {
            await Bun.sleep(200);
            timestamp = this.tableNamesFactory(tableName).migration;
        }

        // the file first: database.json names only files that were written
        const fileName = await this.migrationTemplate.createAlterFile(table, timestamp);

        const database: DatabaseJson = await this.getDbJsonSchema();
        const stored = database.tables.find((t) => t.name === table.name);
        if (stored) stored.alterations = [...(stored.alterations ?? []), timestamp];
        await this.updateDbSchema(database);

        return fileName;
    }


    /**
     * `lakes database --import`: the model and the migration of each table of `schema` that database.json
     * doesn't have yet, then the tables added to database.json (and schema.ts) at once. A table whose model
     * file is already there is left out, never overwritten.
     */
    public async importDatabase(schema: DbSchema, options: ImportOptions = {}): Promise<ImportPlan>
    {
        const database: DatabaseJson = await this.getDbJsonSchema();
        const used = new Set(database.tables.flatMap((t) => [t.migration, ...(t.alterations ?? [])]));

        const fileExists = new Set<string>();
        for (const table of schema.tables) {
            const key = ImportTemplate.tableKey(table.name);
            if (key && await Bun.file(`${lakesTablePath}/${naming.toFileName(key)}.ts`).exists()) fileExists.add(key);
        }

        const plan = this.importTemplate.plan(schema, database.tables, { ...options, used, fileExists });

        // the files first: database.json names only files that were written
        for (const table of plan.tables) await this.importTemplate.writeFiles(table, schema.enums);

        if (plan.tables.length) {
            database.tables.push(...plan.tables.map((t) => t.schema));
            database.tableCount = database.tables.length;
            await this.updateDbSchema(database);
        }

        return plan;
    }


    /**
     * `lakes table -d -a <name>`: deletes the alter migrations `table -a` made for the table and forgets them in
     * database.json; the model and the create migration stay. Like `table -d`, it deletes files only: roll back first.
     * Returns the file names deleted.
     */
    public async deleteAlterFiles(tableName : string): Promise<string[]>
    {
        const table: TableSchema | null = await this.getDatabaseTable(tableName);

        if (!table) {
            throw new LakesError(`no table named ${tableName} in database.json; the tables created with "table -c" are listed there`);
        }

        if (!table.alterations?.length) {
            lakesLogger().info(`table ${table.name} has no alter migrations to delete`);
            return [];
        }

        const deleted = await this.migrationTemplate.deleteAlterFiles(table);

        const database: DatabaseJson = await this.getDbJsonSchema();
        const stored = database.tables.find((t) => t.name === table.name);
        if (stored) delete stored.alterations;
        await this.updateDbSchema(database);

        return deleted;
    }


    /**
     * `lakes table -d <name>`: deletes the model and the migrations of the table and removes it from
     * database.json. Files only: roll the migration back first to drop the table itself.
     */
    public async deleteTableFiles(tableName : string): Promise<string | void>
    {
        // factory of the table name
        const tableSchema : TableSchema  | null =   await this.getDatabaseTable(tableName);

        if (!tableSchema) {
            throw new LakesError(`no table named ${tableName} in database.json; the tables created with "table -c" are listed there`);
        }

        // remove the table from database.json
        await this.deleteTableJson(tableName);
        // delete a table class file
        await this.tableTemplate.deleteFile(tableSchema);
        // delete a table Migration file
        await this.migrationTemplate.deleteFile(tableSchema);
    }

    
}


