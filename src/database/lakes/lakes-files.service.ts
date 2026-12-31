// lakes-files.service.ts: the files of the tables (models, migrations, schema.ts) the CLI writes and deletes
import { readdir } from "node:fs/promises";
import { Injectable } from "../../../container";
import { TableTemplate } from "./templates/table.template";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationTemplate } from "./templates/migration.template";
import { lakesTableMigrationPath, schemaPath } from "./tools/files-location";
import type { TableSchema } from "./interfaces/structure";
import { LakesError } from "./tools/lakes-error";
import { ImportTemplate } from "./templates/import.template";
import type { DbSchema, ImportOptions, ImportPlan } from "./interfaces/introspection";
import { lakesTablePath } from "./tools/files-location";
import { lakesLogger } from "./tools/lakes-logger";
import { naming } from "./hydrator/lakes-naming";


/**
 * What `lakes table` and `lakes database -i` do to the project's files: writes and deletes the model and
 * migrations of a table, and rewrites schema.ts (the DatabaseSchema interface). The tables are read from the
 * files themselves, as the seeds are: a table is its model file `tables/<name>.ts` (whose class extends
 * `BaseModel<Interface>`), with its `<time>_create_<name>.ts` migration and its `<time>_alter_<name>.ts` ones.
 */
@Injectable()
export class LakesFilesService 
{
    // where the files are, from the project's folder (tests point them at a folder of their own)
    protected tablesPath: string = lakesTablePath;
    protected migrationsPath: string = `${lakesTableMigrationPath}/migration`;
    protected schemaFile: string = schemaPath;

    // Accepts dependencies through constructor injection
    constructor(
        private toolService: ToolLakesService,
        private tableTemplate: TableTemplate,  
        private migrationTemplate : MigrationTemplate,
        private importTemplate: ImportTemplate) {}

    // a migration file name: its time, what it does (create / alter) and the table's file name
    private static readonly MIGRATION_FILE = /^(\d{4}_\d{2}_\d{2}_\d{6})_(create|alter)_([a-z0-9-]+)\.ts$/;
    // the interface a model file's class extends BaseModel with: export class UserTable extends BaseModel<User>
    private static readonly MODEL_CLASS = /export\s+class\s+[A-Za-z_]\w*\s+extends\s+BaseModel\s*<\s*([A-Za-z_]\w*)\s*>/;

    // the names of a new table: the SQL name, the class name and a migration time
    private tableNamesFactory(name :string) : TableSchema{
        
        // camelCase key (orderItem), its class (OrderItem); the SQL table is naming.toTableName(key): order_items
        const tableName = naming.toTableKey(name);
        const tableClass:string = this.toolService.capitalizeFirstLetter(tableName);
    
        const timestamp: string = this.toolService.migrationTimestamp();
        
        const tableNames: TableSchema = {name: tableName,  class:tableClass, migration: timestamp }
        
        return tableNames;
    }

    // the .ts files of a folder, by name; none when the folder isn't there yet
    private async filesIn(folder: string): Promise<string[]>
    {
        const files = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [] as string[];
            throw new LakesError(`could not read ${folder}: ${error.message}`, { cause: error });
        });
        return files.filter((file) => file.endsWith('.ts')).sort();
    }

    // the migration files: time, kind and table file name of each create / alter migration
    private async migrationFiles(): Promise<{ file: string; time: string; kind: string; table: string }[]>
    {
        return (await this.filesIn(this.migrationsPath)).flatMap((file) => {
            const match = LakesFilesService.MIGRATION_FILE.exec(file);
            return match ? [{ file, time: match[1]!, kind: match[2]!, table: match[3]! }] : [];
        });
    }

    // the times every migration file starts with: a new migration takes another one
    private async migrationTimes(): Promise<Set<string>>
    {
        const times = (await this.filesIn(this.migrationsPath)).map((file) => /^(\d{4}_\d{2}_\d{2}_\d{6})_/.exec(file)?.[1]);
        return new Set(times.filter((time): time is string => time !== undefined));
    }

    // a table's key from its file name: order-item -> orderItem
    private static keyOf(fileName: string): string
    {
        return fileName.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
    }

    /**
     * The table of this file name (order-item) as its files give it: the interface its model extends
     * BaseModel with (else the key with a capital), its create migration's time, its alter migrations' times.
     * `model` is whether the model file is there.
     */
    private async tableOf(fileName: string, migrations?: { time: string; kind: string; table: string }[]): Promise<{ schema: TableSchema; model: boolean; create: boolean }>
    {
        const key = LakesFilesService.keyOf(fileName);
        const modelFile = Bun.file(`${this.tablesPath}/${fileName}.ts`);
        const model = await modelFile.exists();
        const interfaceName = model ? LakesFilesService.MODEL_CLASS.exec(await modelFile.text())?.[1] : undefined;

        const own = (migrations ?? await this.migrationFiles()).filter((m) => m.table === fileName);
        const create = own.find((m) => m.kind === 'create');
        const alterations = own.filter((m) => m.kind === 'alter').map((m) => m.time);

        const schema: TableSchema = { name: key, class: interfaceName ?? this.toolService.capitalizeFirstLetter(key), migration: create?.time ?? '' };
        if (alterations.length) schema.alterations = alterations;
        return { schema, model, create: create !== undefined };
    }

    /**
     * The tables of the project: each model file of tables/ whose class extends BaseModel (by file name),
     * with its migrations. A file there that isn't a model is left out.
     */
    protected async databaseTables(): Promise<TableSchema[]>
    {
        const migrations = await this.migrationFiles();
        const tables: TableSchema[] = [];
        for (const file of await this.filesIn(this.tablesPath)) {
            const name = file.slice(0, -3);
            if (!/^[a-z][a-z0-9-]*$/.test(name)) continue;
            const text = await Bun.file(`${this.tablesPath}/${file}`).text();
            if (!LakesFilesService.MODEL_CLASS.test(text)) continue;
            tables.push((await this.tableOf(name, migrations)).schema);
        }
        return tables;
    }

    // the table of this name (OrderItem, orderItem and order_item are the same table) as its files give it,
    // when its model file or its create migration is there; else null
    private async getDatabaseTable(tableName : string): Promise<{ schema: TableSchema; model: boolean; create: boolean } | null>
    {
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(tableName)) return null;
        const found = await this.tableOf(naming.toFileName(naming.toTableKey(tableName)));
        return found.model || found.create || found.schema.alterations ? found : null;
    }

    // rewrites schema.ts from the model files of tables/
    private async generatreSchemaFile()
    {
        const tables = await this.databaseTables();

        const interfaces = this.databaseInterface(tables);
        
        return await Bun.write(this.schemaFile, interfaces);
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

    /**
     * `lakes table -c <name>`: the model, the interface and the create migration of a new table, then schema.ts.
     * The name must start with a letter, then letters, digits or _. A table whose model file or create migration
     * is already there is refused before anything is written: no file is made twice.
     */
    public async createTableFiles(tableName : string): Promise<void>
    {
        
        // the name becomes an interface, a class, file names and a table: letters, digits and _ only
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(tableName)) {
            throw new LakesError(`"${tableName}" is not a valid table name: start with a letter, then use letters, digits or _ (orderItem, order_item)`);
        }

        // factory of the table name
        let tableSchema: TableSchema = this.tableNamesFactory(tableName);
        const fileName = naming.toFileName(tableSchema.name);

        // the files there are, as for seeds: a model or a create migration of this table stops it
        const existing = await this.tableOf(fileName);
        if (existing.model) {
            throw new LakesError(`table ${tableSchema.name} already exists: ${this.tablesPath}/${fileName}.ts; choose another name, or delete it first (bun lakes table -d ${tableSchema.name})`);
        }
        if (existing.create) {
            throw new LakesError(`table ${tableSchema.name} already has a create migration: ${this.migrationsPath}/${existing.schema.migration}_create_${fileName}.ts; delete it first (bun lakes table -d ${tableSchema.name})`);
        }

        // migrations run in the order of their times: a time another migration file has waits for the next second
        const used = await this.migrationTimes();
        while (used.has(tableSchema.migration)) {
            await Bun.sleep(200);
            tableSchema = this.tableNamesFactory(tableName);
        }

        // create a table Class file
        await this.tableTemplate.createFile(tableSchema);

        // create a table Migration file
        await this.migrationTemplate.createFile(tableSchema);

        // the new table in DatabaseSchema
        await this.generatreSchemaFile();
    }


    /**
     * The table that `seed -c <name> -t <table>` writes into (OrderItem, orderItem and order_item are the same
     * table): its model file must be there, else a `LakesError`.
     */
    public async seedTable(tableName: string): Promise<TableSchema>
    {
        const table = await this.getDatabaseTable(tableName);
        if (!table?.model) {
            throw new LakesError(`no table named ${tableName}: no model file ${this.tablesPath}/${naming.toFileName(naming.toTableKey(tableName))}.ts; create it first (bun lakes table -c ${tableName}), or leave out -t`);
        }
        return table.schema;
    }

    /**
     * `lakes table -a <name>`: a new migration that changes the table with alterTable(); the table's model file must
     * be there. `table -d` finds it by its file name (`<time>_alter_<name>.ts`) and deletes it too.
     */
    public async alterTableFiles(tableName : string): Promise<string>
    {
        const table = await this.getDatabaseTable(tableName);

        if (!table?.model) {
            throw new LakesError(`no table named ${tableName}: no model file ${this.tablesPath}/${naming.toFileName(naming.toTableKey(tableName))}.ts; create it first (bun lakes table -c ${tableName})`);
        }

        // a migration time no other migration file has: in the same second, wait for the next one
        const used = await this.migrationTimes();
        let timestamp = this.tableNamesFactory(tableName).migration;
        while (used.has(timestamp)) {
            await Bun.sleep(200);
            timestamp = this.tableNamesFactory(tableName).migration;
        }

        return await this.migrationTemplate.createAlterFile(table.schema, timestamp);
    }


    /**
     * `lakes database --import`: the model and the migration of each table of `schema` the project doesn't have
     * yet (no model file of that name), then schema.ts. A table whose model file is already there is left out,
     * never overwritten.
     */
    public async importDatabase(schema: DbSchema, options: ImportOptions = {}): Promise<ImportPlan>
    {
        const existing = await this.databaseTables();
        const used = await this.migrationTimes();

        const fileExists = new Set<string>();
        for (const table of schema.tables) {
            const key = ImportTemplate.tableKey(table.name);
            if (key && await Bun.file(`${this.tablesPath}/${naming.toFileName(key)}.ts`).exists()) fileExists.add(key);
        }

        const plan = this.importTemplate.plan(schema, existing, { ...options, used, fileExists });

        for (const table of plan.tables) await this.importTemplate.writeFiles(table, schema.enums);

        if (plan.tables.length) await this.generatreSchemaFile();

        return plan;
    }


    /**
     * `lakes table -d -a <name>`: deletes the alter migrations `table -a` made for the table (its
     * `<time>_alter_<name>.ts` files); the model and the create migration stay. Like `table -d`, it deletes files
     * only: roll back first. Returns the file names deleted.
     */
    public async deleteAlterFiles(tableName : string): Promise<string[]>
    {
        const table = await this.getDatabaseTable(tableName);

        if (!table) {
            throw new LakesError(`no table named ${tableName}: no model file or migration of it in ${this.tablesPath} or ${this.migrationsPath}`);
        }

        if (!table.schema.alterations?.length) {
            lakesLogger().info(`table ${table.schema.name} has no alter migrations to delete`);
            return [];
        }

        return await this.migrationTemplate.deleteAlterFiles(table.schema);
    }


    /**
     * `lakes table -d <name>`: deletes the model and the migrations of the table (those its files give: also a
     * model or migrations left without the others), then schema.ts. Files only: roll the migration back first to
     * drop the table itself.
     */
    public async deleteTableFiles(tableName : string): Promise<string | void>
    {
        const table = await this.getDatabaseTable(tableName);

        if (!table) {
            throw new LakesError(`no table named ${tableName}: no model file or migration of it in ${this.tablesPath} or ${this.migrationsPath}`);
        }

        // delete a table class file
        if (table.model) await this.tableTemplate.deleteFile(table.schema);
        // delete its migrations: the alter ones, then the create one
        if (table.create) await this.migrationTemplate.deleteFile(table.schema);
        else await this.migrationTemplate.deleteAlterFiles(table.schema);

        await this.generatreSchemaFile();
    }

    
}
