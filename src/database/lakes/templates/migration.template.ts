

import type { TableSchema } from "../interfaces/structure";
import { lakesTableMigrationPath } from "../tools/files-location";
import { Injectable } from "../../../../container";
import { ToolLakesService } from "../tools/tools.service";
import { LakesError } from "../tools/lakes-error";
import { lakesLogger } from "../tools/lakes-logger";


@Injectable()
export class MigrationTemplate {

  constructor(protected toolServices : ToolLakesService){}

  // Define the structure of each table
  async createFile(table: TableSchema) : Promise<string> {

  const tableName = table.name;
  const tableClass :string = table.class;

  const name: string = `${tableName}`;

  const laketableClass : string = `${tableClass}Table`;

  const timestamp: string = table.migration; 

  const fileNanme =  timestamp +'_'+'create_'+ name;


  const content = `

import { AbstractMigration } from "@blm/lakesorm";
import { ${laketableClass}, type ${tableClass} } from "../tables/${tableName}";

export class Migration implements AbstractMigration<${tableClass}> {

  protected name: string  = '${name}s';

  protected timestamp : number = ${timestamp.replaceAll('_','')};
  
  // Run your schema changes here
  public async up(): Promise<${tableClass} | null> {
          
    return new ${laketableClass}().createTable()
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
   *  delete Table Migration File 
   * **/
  async  deleteFile(table: TableSchema)
  {

    const tableMigrationPath: string = `${lakesTableMigrationPath}/migration/${table.migration}_create_${table.name}.ts`;

    const file = Bun.file(tableMigrationPath);

    // Check if the file exists (returns a Promise<boolean>)
    const fileExists = await file.exists(); 

    // create file if it doesn't exist
    if (!fileExists)
    {
      lakesLogger().warn(`LakesORM: ${tableMigrationPath} does not exist; nothing to delete`);
      return;
      
    }  

    // Delete the file asynchronously
    await file.delete();

    lakesLogger().info(` - table ${table.class} Migration file deleted successfully!`)
  
  }

}