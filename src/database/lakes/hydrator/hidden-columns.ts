// hidden-columns.ts

/**
 * The hidden columns of each table, as its model classes declare them: what a join by table name
 * (leftJoin('user', ...), innerJoin('user', ...)) leaves out of the rows, since it has no model.
 * One entry per model class (models are made again and again: new UserTable() in each migration),
 * read when a query runs, so a `hidden` set after the constructor is seen.
 */
const tables = new Map<string, Map<Function, () => readonly string[]>>();

/** Records the hidden columns of a model class's table (snake_case table name). */
export function registerHidden(table: string, model: Function, hidden: () => readonly string[]): void {
  let models = tables.get(table);
  if (!models) tables.set(table, models = new Map());
  models.set(model, hidden);
}

/** The hidden columns (as the models wrote them) of a table, from every model class made so far. */
export function hiddenOf(table: string): string[] {
  const models = tables.get(table);
  // no model class of this table made yet: nothing hidden
  if (!models) return [];
  return [...new Set([...models.values()].flatMap((hidden) => [...hidden()]))];
}
