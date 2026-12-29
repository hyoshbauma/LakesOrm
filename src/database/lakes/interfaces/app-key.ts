/** What DatabaseKeyCtl.writeToEnv() did. */
export interface AppKeyWritten {
  /** The .env file written. */
  path: string;
  /** The file did not exist and was created. */
  created: boolean;
  /** An APP_KEY that was already set was replaced (only with force). */
  replaced: boolean;
}
