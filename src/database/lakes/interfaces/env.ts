/** What LakesEnv.addMissing() did to .env. */
export interface EnvVariablesWritten {
  /** The file. */
  path: string;
  /** Whether .env was created. */
  created: boolean;
  /** The variables added, at the end of the file. */
  added: string[];
  /** The variables .env already set: kept as they are. */
  kept: string[];
}
