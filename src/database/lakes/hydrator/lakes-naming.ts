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

  /**
   * The key of a table (database.json, DatabaseSchema, the model's file name), in camelCase, from the name
   * given to `table -c`: OrderItem, orderItem, order_item and ORDER_ITEM all give orderItem; User gives user.
   */
  toTableKey(name: string): string {
    const plain = name === name.toUpperCase() ? name.toLowerCase() : name;
    const camel = plain.replace(/_([a-zA-Z])/g, (_, char: string) => char.toUpperCase());
    return camel.charAt(0).toLowerCase() + camel.slice(1);
  }

  /** The file name of a table key, in kebab-case: orderItem -> order-item (tables/order-item.ts), user -> user. */
  toFileName(key: string): string {
    return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  }

  /** The SQL table of a table key: snake_case and plural, orderItem -> order_items, user -> users. */
  toTableName(key: string): string {
    return `${this.toSnake(key)}s`;
  }
}

/** The naming every builder uses. */
export const naming = new LakesNamingStrategy();
