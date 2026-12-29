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
   * The key of a table (database.json, DatabaseSchema, the model's file name), in camelCase and singular, from
   * the name given to `table -c`: OrderItem, OrderItems, orderItem, order_items and ORDER_ITEM all give orderItem;
   * User and USERS give user, Category and categories give category, Status gives status.
   */
  toTableKey(name: string): string {
    const plain = name === name.toUpperCase() ? name.toLowerCase() : name;
    const camel = plain.replace(/_([a-zA-Z])/g, (_, char: string) => char.toUpperCase());
    const key = camel.charAt(0).toLowerCase() + camel.slice(1);
    // only the last word is plural: orderItems -> order + Items
    const last = key.match(/[A-Z]?[a-z0-9]*$/)?.[0] ?? '';
    return key.slice(0, key.length - last.length) + this.singular(last);
  }

  /**
   * An English word without its plural ending, when it has one: items -> item, categories -> category,
   * boxes -> box, addresses -> address, statuses -> status, houses -> house; status, address, analysis, item stay as they are.
   */
  singular(word: string): string {
    const lower = word.toLowerCase();
    if (lower.length < 2 || !lower.endsWith('s')) return word;
    if (/[^aeiou]ies$/.test(lower)) return `${word.slice(0, -3)}${word.endsWith('S') ? 'Y' : 'y'}`;
    if (/(ss|x|z|ch|sh)es$/.test(lower)) return word.slice(0, -2);
    // statuses -> status, but houses -> house, causes -> cause
    if (/(^b|stat|camp|bon|vir|cens|corp|foc|nex|syllab|cact|radi)uses$/.test(lower)) return word.slice(0, -2);
    if (/(ss|us|is)$/.test(lower)) return word;
    return word.slice(0, -1);
  }

  /**
   * An English word in the plural, adding s only where it goes: item -> items, category -> categories,
   * box -> boxes, address -> addresses, status -> statuses, key -> keys.
   */
  plural(word: string): string {
    if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
    if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
    return `${word}s`;
  }

  /** The file name of a table key, in kebab-case: orderItem -> order-item (tables/order-item.ts), user -> user. */
  toFileName(key: string): string {
    return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  }

  /**
   * The SQL table of a table key: snake_case and plural on its last word, orderItem -> order_items,
   * user -> users, category -> categories, status -> statuses. A key given in the plural (orderItems) is
   * made singular first, so it never gets a second s.
   */
  toTableName(key: string): string {
    const snake = this.toSnake(this.toTableKey(key));
    const at = snake.lastIndexOf('_') + 1;
    return snake.slice(0, at) + this.plural(snake.slice(at));
  }
}

/** The naming every builder uses. */
export const naming = new LakesNamingStrategy();
