// lakes-naming.ts

/** How names change between TypeScript (camelCase) and SQL (snake_case). */
export class LakesNamingStrategy {
  /** firstName -> first_name. A name already in snake_case is left as it is. */
  toSnake(name: string): string {
    return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  }

  /** first_name -> firstName. */
  toCamel(name: string): string {
    return name.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase());
  }
}

/** The naming every builder uses. */
export const naming = new LakesNamingStrategy();
