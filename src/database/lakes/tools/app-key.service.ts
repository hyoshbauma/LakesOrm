// app-key.service.ts
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Injectable } from '../../../../container';
import { LakesOrmError } from '../errors';
import { envPath } from './location';

/** What writeToEnv() did. */
export interface AppKeyWritten {
  /** The .env file written. */
  path: string;
  /** The file did not exist and was created. */
  created: boolean;
  /** An APP_KEY that was already set was replaced (only with force). */
  replaced: boolean;
}

// an APP_KEY line of .env, with or without `export`, and its value
const APP_KEY_LINE = /^[ \t]*(?:export[ \t]+)?APP_KEY[ \t]*=(.*)$/m;

/**
 * Makes the APP_KEY of encrypted columns and ids (32 random bytes, base64-encoded, as
 * `openssl rand -base64 32` prints them) and writes it in the project's .env.
 */
@Injectable()
export class AppKeyService {

  /** A new key: 32 random bytes, base64-encoded. */
  generate(): string {
    return randomBytes(32).toString('base64');
  }

  /**
   * Writes a new APP_KEY in .env: in place of an empty `APP_KEY=`, or on a new line, or in a new
   * file. An APP_KEY that is already set is kept unless `force` is given: data encrypted with it
   * can't be read with another key.
   */
  async writeToEnv(options: { force?: boolean } = {}, path: string = envPath): Promise<AppKeyWritten> {
    const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw new LakesOrmError(`LakesORM: could not read ${path}: ${error.message}`, { cause: error });
    });

    const line = `APP_KEY="${this.generate()}"`;
    const existing = current === null ? null : APP_KEY_LINE.exec(current);
    const replaced = existing !== null && AppKeyService.valueOf(existing[1]!) !== '';

    if (replaced && !options.force) {
      throw new LakesOrmError(
        `LakesORM: APP_KEY is already set in ${path}. A new key makes everything encrypted with the current one `
        + `unreadable; to replace it anyway, run the command again with --force`
      );
    }

    const next = current === null ? `${line}\n`
      : existing ? current.replace(APP_KEY_LINE, line)
      : `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`;

    try {
      await writeFile(path, next, 'utf8');
    } catch (error) {
      throw new LakesOrmError(`LakesORM: could not write ${path}: ${(error as Error).message}`, { cause: error });
    }

    return { path, created: current === null, replaced };
  }

  // the value of `APP_KEY=...`: without quotes, spaces or a trailing # comment
  private static valueOf(raw: string): string {
    const value = raw.trim();
    const quoted = /^(["'])(.*?)\1/.exec(value);
    if (quoted) return quoted[2]!.trim();

    return value.replace(/[ \t]+#.*$/, '').replace(/^#.*$/, '').trim();
  }
}
