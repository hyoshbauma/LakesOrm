// lakes-env.ts
//
// EnvTemplate: adds variables to the project's .env (`bun run lakes database --config`), removes the
// replica ones (`--remove-replicas`), and the atomic write that `lakes key -g` (LakesKey) uses too.
import { chmod, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { Injectable } from '../../../../container';
import { LakesError } from '../tools/lakes-error';
import { envPath } from '../tools/files-location';
import type { EnvVariablesRemoved, EnvVariablesWritten } from '../interfaces/env';

// NAME= at the start of a line of .env, with or without `export `
const ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/;

/** The project's .env: adds the variables it does not set yet, never changing a line that is there. */
@Injectable()
export class EnvTemplate {

  /**
   * Adds each of `variables` that .env does not set yet, with its value, at the end; the ones it sets
   * (even to an empty value) are kept as they are. Creates .env (readable by its owner only) when
   * there is none. The values are never printed.
   */
  async addMissing(variables: [name: string, value: string][], path: string = envPath): Promise<EnvVariablesWritten> {
    const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw new LakesError(`LakesORM: could not read ${path}: ${error.message}`, { cause: error });
    });

    const eol = current?.includes('\r\n') ? '\r\n' : '\n';
    const lines = current === null ? [] : current.split(/\r?\n/);
    const set = EnvTemplate.assigned(lines);

    const added = variables.filter(([name]) => !set.has(name));
    const kept = variables.filter(([name]) => set.has(name)).map(([name]) => name);
    if (added.length === 0) return { path, created: false, added: [], kept };

    const text = added.map(([name, value]) => `${name}=${EnvTemplate.quote(name, value)}`);
    // after a blank line, at the end; the file keeps its last line break
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length > 0 && lines[lines.length - 1]!.trim() !== '') lines.push('');
    lines.push(...text, '');

    await EnvTemplate.write(path, lines.join(eol), current === null ? 0o600 : undefined);
    return { path, created: current === null, added: added.map(([name]) => name), kept };
  }

  /**
   * Removes the lines of .env that set a variable `remove` accepts (a multi-line value with all its
   * lines), and the blank line the removal leaves doubled. Every other line is kept as it is; nothing
   * is written when no line goes. No .env: nothing to remove. The values are never printed.
   */
  async remove(remove: (name: string) => boolean, path: string = envPath): Promise<EnvVariablesRemoved> {
    const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw new LakesError(`LakesORM: could not read ${path}: ${error.message}`, { cause: error });
    });
    if (current === null) return { path, removed: [] };

    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const kept: string[] = [];
    const removed: string[] = [];
    let quote: string | null = null;  // inside a multi-line value
    let dropping = false;             // that value is being removed
    let after = false;                // a line was removed since the last line kept

    for (const line of current.split(/\r?\n/)) {
      if (quote) {
        if (line.includes(quote)) quote = null;
        if (!dropping) kept.push(line);
        continue;
      }

      const assignment = ASSIGNMENT.exec(line);
      const opened = assignment ? /^[^=]*=[ \t]*(["'`])(.*)$/.exec(line) : null;
      if (opened && !opened[2]!.includes(opened[1]!)) quote = opened[1]!;

      dropping = Boolean(assignment) && remove(assignment![1]!);
      if (dropping) {
        if (!removed.includes(assignment![1]!)) removed.push(assignment![1]!);
        after = true;
        continue;
      }

      // two blank lines where a removed block stood between them: keep one
      if (after && line.trim() === '' && kept.length > 0 && kept[kept.length - 1]!.trim() === '') continue;
      after = false;
      kept.push(line);
    }

    if (removed.length === 0) return { path, removed };
    await EnvTemplate.write(path, kept.join(eol));
    return { path, removed };
  }

  /** The names .env sets, outside multi-line quoted values (a PEM block, for example). */
  static assigned(lines: string[]): Set<string> {
    const names = new Set<string>();
    let quote: string | null = null;

    for (const line of lines) {
      if (quote) {
        // inside a multi-line value: it ends on the line that closes its quote
        if (line.includes(quote)) quote = null;
        continue;
      }

      const assignment = ASSIGNMENT.exec(line);
      if (!assignment) continue;
      names.add(assignment[1]!);

      // NAME="... with no closing quote on the same line opens a multi-line value
      const opened = /^[^=]*=[ \t]*(["'`])(.*)$/.exec(line);
      if (opened && !opened[2]!.includes(opened[1]!)) quote = opened[1]!;
    }

    return names;
  }

  /**
   * `value` as Bun reads it back unchanged: bare when it is plain (5432, db.example), else between
   * backticks with each $ escaped (Bun expands $NAME in every kind of quotes).
   */
  static quote(name: string, value: string): string {
    if (value === '') return '';
    if (/^[A-Za-z0-9_.:\/-]+$/.test(value)) return value;

    const escaped = value.replace(/\$/g, '\\$');
    for (const mark of ['`', "'", '"']) {
      if (!value.includes(mark)) return `${mark}${escaped}${mark}`;
    }
    throw new LakesError(
      `LakesORM: the value of ${name} holds a backtick, a quote and a double quote: .env can't keep it. Set ${name} in .env by hand`
    );
  }

  /**
   * Writes `content` to a file next to `path`, then renames it over it: a crash can't leave .env half
   * written. The file keeps its permissions; a new one gets `mode`.
   */
  static async write(path: string, content: string, mode?: number): Promise<void> {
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
}
