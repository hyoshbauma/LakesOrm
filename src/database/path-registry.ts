import { lakesTableMigrationPath } from "./lakes/tools/files-location";
import type { MigrationPath } from "./lakes/interfaces/migration";

// set ORM table and Migration Paths
export type OrmPath = MigrationPath[];

// Register Table & Migration Path
export const ormPaths : OrmPath = [
    // default paths
    {path : lakesTableMigrationPath, referencesPath: ''}
]


