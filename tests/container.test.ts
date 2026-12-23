import { expect, test } from "bun:test";
import { Container, Injectable, Singleton } from "../container";

test("@Singleton keeps the class name", () => {
  const Wrapped = Singleton(class UserTable {});

  expect(Wrapped.name).toBe("UserTable");
});

test("two @Singleton classes resolve to their own instances", () => {
  const UserTable = Singleton(class UserTable {});
  const OrderTable = Singleton(class OrderTable {});
  Injectable()(UserTable);
  Injectable()(OrderTable);

  const container = new Container().register([UserTable, OrderTable]);

  expect(container.get(UserTable)).toBeInstanceOf(UserTable);
  expect(container.get(OrderTable)).toBeInstanceOf(OrderTable);
  expect(container.get(OrderTable)).not.toBe(container.get(UserTable));
});

test("a constructor parameter typed with an interface or a primitive is refused with its class and position", () => {
  class NeedsString { constructor(public name: string) {} }
  Injectable()(NeedsString);
  Reflect.defineMetadata("design:paramtypes", [String], NeedsString);

  expect(() => new Container().register([NeedsString])).toThrow("NeedsString: constructor parameter 1 has no class the container can build");
});
