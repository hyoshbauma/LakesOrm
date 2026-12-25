import { expect, test } from "bun:test";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";
import { LakesError } from "../src/database/lakes/tools/lakes-error";

process.env.DB_DRIVER = "pgsql";

interface OrderItem { orderId: number; productId: number; quantity: number }

// collapse runs of whitespace so the assertions do not depend on spacing
const sql = (text: string) => text.replace(/\s+/g, " ").trim();

test("a single primary key column stays inline", () => {
  const built = new CreateTableBuilder<{ id: number }>("users").addColumn("id", "SERIAL", { primaryKey: true }).build();
  expect(sql(built.sql)).toBe('CREATE TABLE "users" ( "id" SERIAL PRIMARY KEY );');
});

const orderItems = () => new CreateTableBuilder<OrderItem>("order_items")
  .addColumn("orderId", "INT")
  .addColumn("productId", "INT")
  .addColumn("quantity", "INT", { nullable: false });

test("addPrimaryKeys() writes one composite PRIMARY KEY after the columns", () => {
  const built = orderItems().addPrimaryKeys("orderId", "productId").build();
  expect(sql(built.sql)).toBe(
    'CREATE TABLE "order_items" ( "order_id" INT, "product_id" INT, "quantity" INT NOT NULL, PRIMARY KEY ("order_id", "product_id") );',
  );
});

test("primaryKey: true on several columns is refused and points to addPrimaryKeys()", () => {
  const builder = new CreateTableBuilder<OrderItem>("order_items")
    .addColumn("orderId", "INT", { primaryKey: true })
    .addColumn("productId", "INT", { primaryKey: true });
  expect(() => builder.build()).toThrow(LakesError);
  expect(() => builder.build()).toThrow("use .addPrimaryKeys('orderId', 'productId')");
});

test("primaryKey: true together with addPrimaryKeys() is refused", () => {
  const builder = new CreateTableBuilder<OrderItem>("order_items")
    .addColumn("orderId", "INT", { primaryKey: true })
    .addColumn("productId", "INT")
    .addPrimaryKeys("orderId", "productId");
  expect(() => builder.build()).toThrow("keep only one of them");
});

test("addPrimaryKeys() needs two different columns, in one call, that the table has", () => {
  expect(() => orderItems().addPrimaryKeys("orderId")).toThrow("at least two columns");
  expect(() => orderItems().addPrimaryKeys("orderId", "orderId")).toThrow("more than once");
  expect(() => orderItems().addPrimaryKeys("orderId", "productId").addPrimaryKeys("orderId", "quantity")).toThrow("more than once");
  expect(() => orderItems().addPrimaryKeys("orderId", "missing" as never).build()).toThrow("not a column of the table");
});
