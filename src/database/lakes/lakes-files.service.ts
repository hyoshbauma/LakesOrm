//
import { Injectable } from "../../../container";
import { TableTemplate } from "./templates/table.template";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationTemplate } from "./templates/migration.template";
import { databaseDataPath, schemaPath } from "./tools/files-location";
import type {  DatabaseJson, DateTimeLakes, TableSchema } from "./interfaces/structure";
import { LakesError } from "./tools/lakes-error";

const structure = databaseDataPath + '/database.json';


@Injectable()
export class LakesFilesService 
{
    // Accepts dependencies through constructor injection
    constructor(
        private toolService: ToolLakesService,
        private tableTemplate: TableTemplate,  
        private migrationTemplate : MigrationTemplate) {}

    
    // set the name
    private tableNamesFactory(name :string) : TableSchema{
        
        const tableName = name.toLowerCase();
        const tableClass:string = this.toolService.capitalizeFirstLetter(tableName);
    
        const dateTime : DateTimeLakes = this.toolService.getDateTime();
    
        const timestamp: string = `${dateTime.yeah}_${dateTime.month}_${dateTime.day}_${dateTime.hours}${dateTime.minutes}${dateTime.seconds}`;
        
        const tableNames: TableSchema = {name: tableName,  class:tableClass, migration: timestamp }
        
        return tableNames;
    }

    /**
     * 
     * get the JSON file 
     */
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

    /***/
    private async generatreSchemaFile()
    {

        const tables = await this.databaseTables();

        const interfaces = this.databaseInterface(tables);
        
        return await Bun.write(schemaPath, interfaces);
    }


    private async updateDbSchema (db: DatabaseJson)
    {
        // Writes the data object into 'data.json' formatted with 2 spaces of indentation
        await Bun.write(structure, JSON.stringify(db, null, 2));

        // regenerate the schema
        await this.generatreSchemaFile();
    }


    private databaseInterface(tables : TableSchema[]): string
    {
        // import the files
        let importBuilder = '';

        // tables String schema
        let tableStringBuilder: string = '\n// This enables type-safe table selection \nexport interface DatabaseSchema {';

        // looping in the tables
        for (let index = 0; index < tables.length; index++) {
            //
            let table : TableSchema | undefined = tables[index];

            // import the table class files
            importBuilder = importBuilder + `\nimport type { ${table?.class} } from "../tables/${table?.name }";`;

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


// Relationship
// export type RelationshipType = 'one' | 'many' | 'manyToMany';

//export interface belongsTo<T extends object = DatabaseSchema> {
//  type: RelationshipType; // e.g., 'one', 'many'
//  foreignKey: ColumnNames<T>;    // The actual database foreign key column name
//  isInverse?: boolean;    // True if this relationship is the "many" side of a 1:N link
//  targetModel : Object;    // The name/class of the related model
//  tableKey?: string;
//}


`;


        const schema: string = importBuilder +'\n'+ tableStringBuilder;

        return schema;

    }

    /*
    *
    **/
    protected async databaseTables(): Promise<TableSchema[]>
    {

        // database
        const database: DatabaseJson = await this.getDbJsonSchema();

        // tables schema
        let tables: TableSchema[] = database.tables;

        return tables;
    }

    private async getDatabaseTable(tableName : string): Promise<TableSchema | null>
    {
        const tables: TableSchema[] = await this.databaseTables();

        // the caller reports a missing table
        return tables.find(table => table.name === tableName.toLowerCase()) ?? null;
    }


    private ifTableExist(tableName : string, database : DatabaseJson ): boolean
    {

        let tables = database.tables;

        // the caller reports a table already created
        return tables.some(table => table.name === tableName.toLowerCase());
    }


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

    private async deleteTableJson(tableName : string )
    {

        // get the database
        const database: DatabaseJson = await this.getDbJsonSchema();


        database.tables = database.tables.filter((element) => {
            // Return true to keep the element, false to discard it
            return element.name != tableName.toLowerCase()
            });

        // adjust the count
        database.tableCount = database.tables.length; 

        // update database
        await this.updateDbSchema(database);
    }


    /****/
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


