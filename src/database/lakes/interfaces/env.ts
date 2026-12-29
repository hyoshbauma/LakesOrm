/** What EnvTemplate.addMissing() did to .env. */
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

/** What EnvTemplate.remove() took out of .env. */
export interface EnvVariablesRemoved {
  /** The file. */
  path: string;
  /** The variables removed (none when .env is not there). */
  removed: string[];
}
