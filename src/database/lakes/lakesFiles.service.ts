//
import { Injectable } from "../../../container";
import { TableTemplateService } from "./templates/table.template";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationTemplateService } from "./templates/migration.template";
import { databaseDataPath, schemaPath } from "./tools/location";
import type {  DatabaseJson, DateTimeLakes, TableSchema } from "./interfaces/structure";
import { LakesOrmError } from "./errors";

const structure = databaseDataPath + '/database.json';


@Injectable()
export class LakesFilesService 
{
    // Accepts dependencies through constructor injection
    constructor(
        private toolService: ToolLakesService,
        private tableTemplateService: TableTemplateService,  
        private migrationTemplateService : MigrationTemplateService) {}

    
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
            throw new LakesOrmError(`${path} is not valid JSON: ${(error as Error).message}. Fix the file, or restore it from version control`, { cause: error });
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
export type RelationshipType = 'one' | 'many' | 'manyToMany';

export interface belongsTo<T extends object = DatabaseSchema> {
  type: RelationshipType; // e.g., 'one', 'many'
  foreignKey: ColumnNames<T>;    // The actual database foreign key column name
  isInverse?: boolean;    // True if this relationship is the "many" side of a 1:N link
  targetModel : Object;    // The name/class of the related model
  tableKey?: string;
}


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

        // Find the object where the id matches 3
        const result = tables.find(table => table.name === tableName.toLowerCase());

        // if table was found
        if(result) return result;

        console.log('TableSchema can not be found');

        return null;
    }


    private ifTableExist(tableName : string, database : DatabaseJson ): boolean
    {

        let tables = database.tables;

        // Find the object where the id matches 3
        const result : TableSchema | undefined = tables.find(table => table.name === tableName.toLowerCase());

        // check if the table was already created
        if(result)
        {
            const error  = `Table ${tableName} already exit`;
            console.log(error);
            return true;  
        }

        return false;  
    }


    private async addTableJson(tableSchema: TableSchema  )
    {

        // get the database
        const database: DatabaseJson = await this.getDbJsonSchema();

        // check if the table exist
        if(this.ifTableExist(tableSchema.name, database)) throw new LakesOrmError(`table ${tableSchema.name} already exists in database.json; choose another name, or delete it first (bun lakes table -d ${tableSchema.name})`);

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
        
        // factory of the table name
        const tableSchema: TableSchema = this.tableNamesFactory(tableName);

        // add the table to the JSON Database
        await this.addTableJson(tableSchema);

        // create a table Class file
        await this.tableTemplateService.createFile(tableSchema);

        // create a table Migration file
        await this.migrationTemplateService.createFile(tableSchema);

    }


    public async deteleTableFiles(tableName : string): Promise<string | void>
    {
        // factory of the table name
        const tableSchema : TableSchema  | null =   await this.getDatabaseTable(tableName);

        if (!tableSchema) {
            throw new LakesOrmError(`no table named ${tableName} in database.json; the tables created with "table -c" are listed there`);
        }

        // remove the table from database.json
        await this.deleteTableJson(tableName);
        // delete a table class file
        await this.tableTemplateService.deleteFile(tableSchema);
        // delete a table Migration file
        await this.migrationTemplateService.deleteFile(tableSchema);
    }

    
}


