// module-loader.ts: loads the project's generated files that export one class (migrations, seeds)
import * as path from 'path';
import { readdir } from 'node:fs/promises';
import type { LoadedModule } from '../interfaces/module-loader';
import { LakesError } from './lakes-error';

/**
 * Imports every .ts/.js file of `folder` (relative to the working directory), in file-name order, and makes
 * an instance of the class each one exports as `exportName`. A missing folder means no files. A file that
 * can't be imported, or exports no such class, is a `LakesError` naming it: `kind` (migration, seed) and
 * `hint` (how the export is written) go in that message.
 */
export async function loadModules<T>(folder: string, exportName: string, kind: string, hint: string): Promise<LoadedModule<T>[]> {
  const absolute = path.resolve(process.cwd(), folder);

  // no folder yet means no files
  const files = await readdir(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });

  const loaded: LoadedModule<T>[] = [];

  for (const file of files.filter((f) => f.endsWith('.ts') || f.endsWith('.js')).sort()) {
    // an absolute path: import() finds it from any working directory
    const filePath = path.join(absolute, file);
    // a syntax error or a missing import is reported with the file's name
    let module: Record<string, unknown>;
    try {
      module = await import(filePath);
    } catch (error) {
      throw new LakesError(`${kind} ${file} could not be loaded: ${(error as Error).message}`, { cause: error });
    }

    const moduleClass = module[exportName];
    if (typeof moduleClass !== 'function') {
      throw new LakesError(`${kind} ${file} must export a class named ${exportName} (${hint})`);
    }

    loaded.push({ file, instance: new (moduleClass as new () => T)() });
  }

  return loaded;
}

/**
 * Binds a method to its instance, so that it can use `this`; toString() keeps returning the method's source,
 * which checksums are computed from.
 */
export function bindMethod<F extends (...args: never[]) => unknown>(instance: object, method: F): F {
  return Object.assign(method.bind(instance), { toString: () => method.toString() }) as F;
}

/** The leading digits of a file name (`20261231101500_roles.ts`), or 0 when there are none. */
export function fileTimestamp(filename: string): number {
  const match = filename.match(/^(\d+)/);
  return match ? parseInt(match[1]!, 10) : 0;
}
