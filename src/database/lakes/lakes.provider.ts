import { Container, Injectable } from "../../../container";
import { ToolLakesService } from "./tools/tools.service";
import { MigrationCtl } from "./ctl/migration";
import { MigrationTemplate } from "./templates/migration.template";
import { TableTemplate } from "./templates/table.template";
import { LakesFilesService } from "./lakes-files.service";
import { LakesCtlService } from "./ctl/lakes-ctl.service";
import { DatabaseKeyCtl } from "./ctl/database-key";
import { DatabaseConfigTemplate } from "./templates/database-config.template";
import { EnvTemplate } from "./templates/env.template";
import { ImportTemplate } from "./templates/import.template";
import { LakesIntrospector } from "./tools/lakes-introspector";
import { LakesPoolCheckCtl } from "./ctl/lakes-pool-check";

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
      MigrationCtl,
      LakesFilesService,
      DatabaseKeyCtl,
      DatabaseConfigTemplate,
      EnvTemplate,
      LakesIntrospector,
      LakesPoolCheckCtl,
      LakesCtlService
    ]);
    
  }

  /**
   * GET the Migration 
   * */
  getMigration(){
    return this.get(MigrationCtl);
  }

  getLakesCtlOf(){
    return this.get(LakesCtlService);
  }


}