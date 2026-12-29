

import type { TableSchema } from "../interfaces/structure";
import { lakesTablePath } from "../tools/files-location";
import { Injectable } from "../../../../container";
import { LakesError } from "../tools/lakes-error";
import { lakesLogger } from "../tools/lakes-logger";
import { naming } from "../hydrator/lakes-naming";


/** Writes and deletes the model file of a table (src/database/lakes/tables/<name>.ts, kebab-case: order-item.ts): its interface and its model class. */
@Injectable()
export class TableTemplate {

  /** `table -c`: writes the model file of `table`, with an interface holding id, createdAt and updatedAt to fill in. */
  async createFile(table: TableSchema) : Promise<void> {

  const tableName = table.name;
  const tableClass:string = table.class;
  // the SQL table: snake_case and plural (orderItem -> order_items)
  const sqlTable = naming.toTableName(tableName);


  const content = `
import { BaseModel, Injectable, Singleton } from "lakesorm";
import type { ColumnNames } from "../interfaces/schema";

// These types mirror your actual database tables
export interface ${tableClass} {
  readonly id? : number,
  createdAt?: Date,
  updatedAt?: Date,
}
  

/*
* ${tableClass} Table 
*/
@Singleton
@Injectable()
export class ${tableClass}Table extends BaseModel<${tableClass}>{

  protected override tableName = '${sqlTable}';
  // column to encrypt
  protected override encryptedColumns: ColumnNames<${tableClass}>[] = [];
  // column to hide
  protected override hidden : ColumnNames<${tableClass}>[] = [];
  // id columns to store encrypted: the id, and foreign keys that point at an encrypted id
  protected override encryptedIds: ColumnNames<${tableClass}>[] = [];
          
  constructor()
  {
    super('${sqlTable}');
  }
    
    
    
} `;

    

    const tablePath: string = `${lakesTablePath}/${naming.toFileName(tableName)}.ts`;

    try {
      await Bun.write(tablePath, content);
    } catch (error) {
      throw new LakesError(`could not write ${tablePath}: ${(error as Error).message}`, { cause: error });
    }


    lakesLogger().info(` ++ table ${tableName} File created successfully!`);
    lakesLogger().info(` - table ${tableClass} Interface created successfully!`);
    lakesLogger().info(` - table ${tableClass} Class created successfully!`);
  }


  /** `table -d`: deletes the model file of `table`; a warning when it is not there. */
  async  deleteFile(table: TableSchema)
  {

    const tablePath: string = `${lakesTablePath}/${naming.toFileName(table.name)}.ts`;

    const file = Bun.file(tablePath);

    // Check if the file exists (returns a Promise<boolean>)
    const fileExists = await file.exists(); 

    // nothing to delete: say so and stop
    if (!fileExists)
    {
      lakesLogger().warn(`LakesORM: ${tablePath} does not exist; nothing to delete`);
      return;
      
    }  

    // Delete the file asynchronously
    await file.delete();

    lakesLogger().info(` -- table ${table.name} File deleted successfully!`)
    lakesLogger().info(` - table ${table.class} Interface deleted successfully!`)
    lakesLogger().info(` - table ${table.class} Class deleted successfully!`)
  
  }

}