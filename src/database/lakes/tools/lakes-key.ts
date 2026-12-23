// lakes-key.ts
//
// LakesKey: makes the APP_KEY of encrypted columns and ids and writes it in the project's .env
// (`bun run lakes key -g`). LakesCrypto (lakes-crypto.ts) is what uses the key.
import { randomBytes } from 'node:crypto';
import { chmod, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { Injectable } from '../../../../container';
import { LakesError } from './lakes-error';
import { envPath } from './files-location';
import type { AppKeyWritten } from '../interfaces/app-key';

// an APP_KEY line of .env: its `export ` prefix, if any, and its value
const APP_KEY_LINE = /^([ \t]*(?:export[ \t]+)?)APP_KEY[ \t]*=(.*)$/;

// the APP_KEY assignments of a .env, outside multi-line quoted values (a PEM block, for example)
function appKeyLines(lines: string[]): number[] {
  const found: number[] = [];
  let quote: string | null = null;

  lines.forEach((line, index) => {
    if (quote) {
      // inside a multi-line value: it ends on the line that closes its quote
      if (line.includes(quote)) quote = null;
      return;
    }

    if (APP_KEY_LINE.test(line)) found.push(index);

    // NAME="... with no closing quote on the same line opens a multi-line value
    const opened = /^[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*(["'])(.*)$/.exec(line);
    if (opened && !opened[2]!.includes(opened[1]!)) quote = opened[1]!;
  });

  return found;
}

/**
 * Makes the APP_KEY of encrypted columns and ids (32 random bytes, base64-encoded, as
 * `openssl rand -base64 32` prints them) and writes it in the project's .env.
 */
@Injectable()
export class LakesKey {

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
      throw new LakesError(`LakesORM: could not read ${path}: ${error.message}`, { cause: error });
    });

    const key = `APP_KEY="${this.generate()}"`;
    if (current === null) {
      // a new .env holds a secret: only its owner can read it
      await LakesKey.write(path, `${key}\n`, 0o600);
      return { path, created: true, replaced: false };
    }

    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const lines = current.split(/\r?\n/);
    const found = appKeyLines(lines);

    // Bun reads the last APP_KEY of .env: that is the one in use, and the one replaced
    const last = found[found.length - 1];
    const match = last === undefined ? null : APP_KEY_LINE.exec(lines[last]!);
    const replaced = match !== null && LakesKey.valueOf(match[2]!) !== '';

    if (replaced && !options.force) {
      throw new LakesError(
        `LakesORM: APP_KEY is already set in ${path}. A new key makes everything encrypted with the current one `
        + `unreadable; to replace it anyway, run the command again with --force`
      );
    }

    if (last === undefined) {
      // no APP_KEY yet: a new line at the end
      if (lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, key);
      else lines.push(key, '');
    } else {
      // the line Bun reads gets the key, keeping its `export `; earlier ones were ignored: commented out
      lines[last] = `${match![1]}${key}`;
      for (const index of found.slice(0, -1)) lines[index] = `# ${lines[index]}`;
    }

    await LakesKey.write(path, lines.join(eol));
    return { path, created: false, replaced };
  }

  // written to a file next to it, then renamed over it: a crash can't leave .env half written.
  // The file keeps its permissions; a new one gets `mode`.
  private static async write(path: string, content: string, mode?: number): Promise<void> {
    const temporary = `${path}.${process.pid}.tmp`;
    try {
      const permissions = mode ?? (await stat(path)).mode & 0o777;
      await writeFile(temporary, content, { encoding: 'utf8', mode: permissions });
      await chmod(temporary, permissions);
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw new LakesError(`LakesORM: could not write ${path}: ${(error as Error).message}`, { cause: error });
    }
  }

  // the value of `APP_KEY=...`: without quotes, spaces or a trailing # comment
  private static valueOf(raw: string): string {
    const value = raw.trim();
    const quoted = /^(["'])(.*?)\1/.exec(value);
    if (quoted) return quoted[2]!.trim();

    return value.replace(/[ \t]+#.*$/, '').replace(/^#.*$/, '').trim();
  }
}
