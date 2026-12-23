

import type { TableSchema } from "../interfaces/structure";
import { lakesTablePath } from "../tools/files-location";
import { Injectable } from "../../../../container";
import { LakesError } from "../tools/lakes-error";
import { lakesLogger } from "../tools/lakes-logger";


@Injectable()
export class TableTemplate {

  // Define the structure of each table
  async createFile(table: TableSchema) : Promise<void> {

  const tableName = table.name;
  const tableClass:string = table.class;


  const content = `
import { BaseModel, Injectable, Singleton } from "@blm/lakesorm";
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

  protected override tableName = '${tableName}s';
  // column to encrypt
  protected override encryptedColumns: ColumnNames<${tableClass}>[] = [];
  // column to hide
  protected override hidden : ColumnNames<${tableClass}>[] = [];
  // id columns to store encrypted: the id, and foreign keys that point at an encrypted id
  protected override encryptedIds: ColumnNames<${tableClass}>[] = [];
          
  constructor()
  {
    super('${tableName}s');
  }
    
    
    
} `;

    

    const tablePath: string = `${lakesTablePath}/${tableName}.ts`;

    try {
      await Bun.write(tablePath, content);
    } catch (error) {
      throw new LakesError(`could not write ${tablePath}: ${(error as Error).message}`, { cause: error });
    }


    lakesLogger().info(` ++ table ${tableName} File created successfully!`);
    lakesLogger().info(` - table ${tableClass} Interface created successfully!`);
    lakesLogger().info(` - table ${tableClass} Class created successfully!`);
  }


  /**
   *  drop table
   * **/
  async  deleteFile(table: TableSchema)
  {

    const tablePath: string = `${lakesTablePath}/${table.name}.ts`;

    const file = Bun.file(tablePath);

    // Check if the file exists (returns a Promise<boolean>)
    const fileExists = await file.exists(); 

    // create file if it doesn't exist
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