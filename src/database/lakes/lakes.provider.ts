import { Container, Injectable } from "../../../container";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationService } from "./migration.service";
import { MigrationTemplate } from "./templates/migration.template";
import { TableTemplate } from "./templates/table.template";
import { LakesFilesService } from "./lakes-files.service";
import { LakesCtlService } from "./lakes-ctl.service";
import { LakesKey } from "./tools/lakes-key";
import { DatabaseConfigTemplate } from "./templates/database-config.template";
import { LakesEnv } from "./tools/lakes-env";
import { ImportTemplate } from "./templates/import.template";
import { LakesIntrospector } from "./tools/lakes-introspector";
import { LakesCheck } from "./tools/lakes-check";

// 
@Injectable()
export class LakesServiceProvider extends Container
{

  constructor(){
    super();

    // Lakes Service Provider Initialization
    // Register an on-demand generation factory function
    this.register([
      ToolLakesService, 
      TableTemplate, 
      MigrationTemplate,
      ImportTemplate,
      MigrationService,
      LakesFilesService,
      LakesKey,
      DatabaseConfigTemplate,
      LakesEnv,
      LakesIntrospector,
      LakesCheck,
      LakesCtlService
    ]);
    
  }

  /**
   * GET the Migration 
   * */
  getMigration(){
    return this.get(MigrationService);
  }

  getLakesCtlOf(){
    return this.get(LakesCtlService);
  }


}