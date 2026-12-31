// module-loader.ts: what tools/module-loader.ts gives back

/** A file of the project loaded by `loadModules()`: its name and an instance of the class it exports. */
export interface LoadedModule<T> {
  /** The file name, with its extension. */
  file: string;
  /** An instance of the exported class. */
  instance: T;
}
