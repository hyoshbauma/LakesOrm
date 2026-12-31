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
import { SeedCtl } from "./ctl/seed";
import { SeedTemplate } from "./templates/seed.template";
import { SeedExportCtl } from "./ctl/seed-export";

/**
 * The container of the CLI: builds every service the `lakes` commands use (templates, file service,
 * migration runner, seeds, key, database configuration, import and check) once.
 */
@Injectable()
export class LakesServiceProvider extends Container
{

  /** Builds every service of the CLI. */
  constructor(){
    super();

    // build every CLI service once; LakesCtlService, last, gets the others injected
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
      SeedCtl,
      SeedTemplate,
      SeedExportCtl,
      LakesCtlService
    ]);
    
  }

  /** The migration runner. */
  getMigration(){
    return this.get(MigrationCtl);
  }

  /** LakesCtlService: what the CLI runs, given to lakesOrmCtl(). */
  getLakesCtlOf(){
    return this.get(LakesCtlService);
  }


}