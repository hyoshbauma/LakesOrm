

import type { TableSchema } from "../interfaces/structure";
import { lakesTableMigrationPath } from "../tools/files-location";
import { Injectable } from "../../../../container";
import { ToolLakesService } from "../tools/tools.service";
import { LakesError } from "../tools/lakes-error";
import { lakesLogger } from "../tools/lakes-logger";
import { naming } from "../hydrator/lakes-naming";


/**
 * Writes and deletes the migration files of a table (src/database/lakes/migration/): the create migration of
 * `table -c` and the alter migrations of `table -a`.
 */
@Injectable()
export class MigrationTemplate {

  /** @param toolServices names and timestamps */
  constructor(protected toolServices : ToolLakesService){}

  /**
   * `table -c`: writes `<timestamp>_create_<name>.ts` (the name in kebab-case: order-item), a migration whose up() creates the table (id and
   * timestamps to start with) and whose down() drops it. Returns the file name.
   */
  async createFile(table: TableSchema) : Promise<string> {

  const tableName = table.name;
  const tableClass :string = table.class;

  const name: string = `${tableName}`;

  const laketableClass : string = `${tableClass}Table`;

  const timestamp: string = table.migration; 

  const fileNanme =  timestamp +'_'+'create_'+ naming.toFileName(name);


  const content = `

import { AbstractMigration } from "lakesorm";
import { ${laketableClass}, type ${tableClass} } from "../tables/${naming.toFileName(tableName)}";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<${tableClass}> {

  protected name: string  = '${naming.toTableName(name)}';

  protected timestamp : number = ${timestamp.replaceAll('_','')};
  
  // Run your schema changes here
  public async up(): Promise<${tableClass} | null> {
          
    return new ${laketableClass}().createTable<DatabaseSchema>()
      .addColumn('id', 'SERIAL', { primaryKey: true })
      .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
      .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
      .execute();
  }
  
  // Reverse your schema changes here (Rollback)
  public async down(): Promise<${tableClass} | null> {
           
    return new ${laketableClass}().dropTable().execute();

  }
}
    
   `;

    const tableMigrationPath: string = `${lakesTableMigrationPath}/migration/${fileNanme}.ts`;

    try {
      await Bun.write(tableMigrationPath, content);
    } catch (error) {
      throw new LakesError(`could not write ${tableMigrationPath}: ${(error as Error).message}`, { cause: error });
    }

    lakesLogger().info(` - table ${tableClass} Migration file created successfully!`);

    return fileNanme;
  }


  /**
   * `lakes table -a <name>`: a migration that changes a table made with `table -c`, with alterTable().
   * `timestamp` is the alteration's own (later than the table's); the migration is named
   * alter_<SQL table>_<timestamp> (alter_order_items_...) so that each one is tracked on its own.
   */
  async createAlterFile(table: TableSchema, timestamp: string) : Promise<string> {

    const tableClass: string = table.class;
    const laketableClass: string = `${tableClass}Table`;
    const digits: string = timestamp.replaceAll('_', '');
    const fileName: string = `${timestamp}_alter_${naming.toFileName(table.name)}`;

    const content = `

import { AbstractMigration } from "lakesorm";
import { ${laketableClass}, type ${tableClass} } from "../tables/${naming.toFileName(table.name)}";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<${tableClass}> {

  protected name: string  = 'alter_${naming.toTableName(table.name)}_${digits}';

  protected timestamp : number = ${digits};

  // Run your schema changes here: add the new columns to the ${tableClass} interface too
  public async up(): Promise<${tableClass} | null> {

    return new ${laketableClass}().alterTable<DatabaseSchema>()
      // .addColumn('status', 'VARCHAR(50)', { nullable: true })
      // .addColumn('productId', 'INT', { foreignKey: { table: 'product', column: 'id', onDelete: 'CASCADE' } })
      // .dropColumn('oldColumn')
      .execute();
  }

  // Reverse your schema changes here (Rollback)
  public async down(): Promise<${tableClass} | null> {

    return new ${laketableClass}().alterTable<DatabaseSchema>()
      // .dropColumn('status')
      // .dropColumn('productId')
      // .addColumn('oldColumn', 'VARCHAR(255)', { nullable: true })
      .execute();
  }
}

   `;

    const tableMigrationPath: string = `${lakesTableMigrationPath}/migration/${fileName}.ts`;

    try {
      await Bun.write(tableMigrationPath, content);
    } catch (error) {
      throw new LakesError(`could not write ${tableMigrationPath}: ${(error as Error).message}`, { cause: error });
    }

    lakesLogger().info(` - table ${tableClass} alter Migration file ${fileName}.ts created successfully!`);

    return fileName;
  }


  /** `table -d`: deletes the create migration of the table and its alter migrations; a warning for a file that is not there. */
  async  deleteFile(table: TableSchema)
  {
    await this.deleteAlterFiles(table);

    await this.deleteMigrationFile(`${table.migration}_create_${naming.toFileName(table.name)}`, `table ${table.class} Migration file`);
  }

  /** Deletes the alter migrations `table -a` made for the table; returns their file names. */
  async deleteAlterFiles(table: TableSchema): Promise<string[]>
  {
    const names = (table.alterations ?? []).map((timestamp) => `${timestamp}_alter_${naming.toFileName(table.name)}`);
    for (const name of names) {
      await this.deleteMigrationFile(name, `table ${table.class} alter Migration file ${name}.ts`);
    }
    return names;
  }

  // deletes one migration file; `label` names it in the messages
  private async deleteMigrationFile(fileName: string, label: string)
  {
    const tableMigrationPath: string = `${lakesTableMigrationPath}/migration/${fileName}.ts`;

    const file = Bun.file(tableMigrationPath);

    // Check if the file exists (returns a Promise<boolean>)
    const fileExists = await file.exists(); 

    // nothing to delete: say so and stop
    if (!fileExists)
    {
      lakesLogger().warn(`LakesORM: ${tableMigrationPath} does not exist; nothing to delete`);
      return;
      
    }  

    // Delete the file asynchronously
    await file.delete();

    lakesLogger().info(` - ${label} deleted successfully!`)
  
  }

}