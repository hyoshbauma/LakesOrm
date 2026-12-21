# Lakes ORM

LakesORM is a modern Object-Relational Mapper (ORM) built specifically for TypeScript (Bun) developers, designed to simplify PostgreSQL database interactions. Currently in the Staging phase, version 0.1.67 is an actively developed release, focusing on robust data modelling and type safety for complex applications.

---

## Tech Stack

| Layers | Technology |
|---|---|
| Node | Version 22, NPM version 11.19.0 |
| Database | PostgreSQL 18 or higher  |



## Quick Start

You need a Local NPM registry; this documentation uses Verdaccio
Verdaccio can be installed in 2 ways :

| Type | Installation details |
|---|---|
| NPM | `Install globally via npm`|  
| Docker| `Run a Docker container` | 



1. Install dependencies
```bash
bun install
```
2. To build the npm package:
```bash
bun run build
```

Skip step 3 if you have a local or online NPM registry; then update step 7 correctly


3.1 Install globally via npm (Local NPM registry)
```bash
npm install -g verdaccio
```
3.2 Launch the local registry by running:
```bash
verdaccio
```

By default, the server will start running at http://localhost:4873


3.3 Point npm to your Local Registry

```bash
npm config set registry http://localhost:4873/
```
Alternatively, create a .npmrc file inside a specific project root and add registry=http://localhost:4873/ to isolate its use


3.4 To publish packages, create a user profile in your local instance:

```bash
npm adduser --registry http://localhost:4873/
```
4. Run npm publish inside the LakesORM directory.

```bash
npm publish
```


5. Create a new Bun project
```bash
bun create hono@latest my-app
```

6. cd into the project you have created
```bash
cd my-app
```

7. Install the npm dependency from Verdaccio
```bash
bun add  @blm/lakesorm
```

## Key Environment Variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Set connection to Postgres |
| `APP_KEY` | Key for encrypted columns: 32 random bytes, base64-encoded (`openssl rand -base64 32`). Set it in production, before storing encrypted data. Without it a built-in key is used, which is public. Values stored with the built-in key stay readable after `APP_KEY` is set, and are encrypted with `APP_KEY` when they are written again |

Full variable reference: [.env.example](.env.example)


## Folders and Files Command Setup

Before runing any commands, please add this to your package.json

```typescript
// Then add the lakes command to your existing package.json.
{
  "scripts": {
    "lakes": "bun run ./src/database/lakes/ctl.ts"
    }
}
```

Before using the foreign key

```typescript
// Then add this in your tsconfig.json
"compilerOptions": {

    //....

    "paths": {
        "src/*": ["./src/*"],
        "@lakes/*": ["./src/database/lakes/*"]
        }
}
```

```bash

# Create  these folders and inside them create the file named ctl.ts
./
└── src/
    └── database/
        └── lakes/
            └── ctl.ts


# please copy this in the ctl.ts file

#. All migration files and Repository files will be in lakes directory, migration direction and tables directory respectively

```

To initialize the command layer, you need to configure the Lakecopy the code below in the ctl.ts file


```typescript
// ctl.ts

import { LakesCtlFacade, LakesServiceProvider, lakesOrmCtl } from '@blm/lakesorm';

// Instantiate the ORM Provider
const lakesProvider = new LakesServiceProvider();

// Get the LakeCtlFacade
const lakesClt: LakesCtlFacade = lakesProvider.getLakesCtlOf();

// Import the ORM commands
const OrmCtl = lakesOrmCtl(lakesClt);

```

## Key Commands

Help commands
```bash
bun run lakes --help
```


Create a table's Repository, table's interface in one file and the migration file
```bash
bun run lakes table --create User
```
Or short format
```bash 
bun run lakes table -c User
```


Delete a table's Repository, table's interface in one file and the migration file
```bash
bun run lakes table --delete User
```
Or short format
```bash
bun run lakes table -d User
```


Migration system initialised (Just needed to run once Or Never)
```bash
bun run lakes migrate --init
```
Or short format
```bash
bun run lakes migrate -i
```

Migration status
```bash
bun run lakes migrate --status
```

Or short format
```bash
bun run lakes migrate -s
```

Run the migration up to the Database
```bash
bun run lakes migrate --up
```

Or short format
```bash
bun run lakes migrate -u
```
Run the migration down to the Database
```bash
bun run lakes migrate --down
```
Or short format
```bash
bun run lakes migrate -d
```

## Some Migration codes (Don't copy this code)

Some code are auto-generatated for you in the migration file, you have to add only the column like :  

Please remember that Tables' Interfaces needed to be configured/set first before working on the migration files

```typescript

// These types mirror your actual database tables
export interface User {
  readonly id? : number,
  firstName: string,
  lastName: string,
  telephone: string,
  createdAt?: Date,
  updatedAt?: Date,
}

```

This just a example of migration (part of it actualy)

```typescript

// src/database/lakes/migration/2026_09_30_121851_create_user.ts

// Run your schema changes here
public async up(): Promise<User | null> {
          
    return new UserTable().createTable()
        .addColumn('id', 'SERIAL', { primaryKey: true })  // default comes with the migration file
        .addColumn('firstName', 'TEXT') // to be added as you set your Interface
        .addColumn('lastName', 'TEXT')  // to be added as you set your Interface
        .addColumn('telephone', 'TEXT', {unique: true, nullable: false})  // to be se by you
        .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'}) // default comes with the migration file
        .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'}) // default comes with the migration file
        .save();
}

```

Example of add Generated Column and Foreign Key

```typescript

// src/database/lakes/migration/2026_09_30_121783_create_order.ts

// Run your schema changes here
public async up(): Promise<Order | null> {
          
    return new OrderTable().createTable()
        .addColumn('id', 'SERIAL', { primaryKey: true })
        .addColumn('quanty', 'INT', {nullable: false})
        .addColumn('price', 'INT', {nullable: false})
        .addGeneratedColumn('total', 'INT', ['quanty','price'], 'quanty * price')
        .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
        .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})
        .addColumn('userId', 'INT', { foreignKey: {table: 'user', column: 'id'}})
        .save();
}

```

Exemple of Insert

```typescript

// src/controller/user-controller.ts

// Insert One
const insertQuery = await userTable.createQuery()
    .values({
      firstName: 'John',
      lastName: 'Kwena',
      telephone: "24398321432141",
      createdAt: new Date(),
      updatedAt: new Date()
    })
  .save();


//  Multible insert or builk insert
const insertBulkQuery = await userTable.insertQuery()
  .values(
    [
      {
        firstName: 'Linda',
        lastName: 'Zhone',
        telephone: "24398321432142"
      },
      {
        firstName: 'Kakule',
        lastName: 'Bahati',
        telephone: "243983214321413"
      }
    ],
  )
  .save();



// upset Query
const upsetQuery  = await userTable.upsetQuery()
    .values(
      [
        {
          firstName: 'Linda',
          lastName: 'Zhone',
          telephone: "24398321432142"
        },
        {
          firstName: 'Kakule',
          lastName: 'Bahati',
          telephone: "243983214321413"
        }
      ]
    )
    .conflictOn('telephone') // these column must have unique constrain set
    .doUpdateSet('firstName', 'lastName', 'telephone')
    .save()

console.log(upsetQuery);

```


Example of ORM Transactions

```typescript 

// src/controller/user-controller.ts

// add this to your code

const userTable: UserTable = new UserTable();

const orderTable: OrderTable = new OrderTable();

try {
        
  // 1. Initialize the Transaction Builder
  const txBuilder = new TransactionBuilder();

  // start the Transaction
  await txBuilder.begin();

  // --- Define the Transaction Logic ---

  // Operation 1: Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 1: Inserting user...");

    const insertQuery: BuiltQuery = userTable.createQuery()
      .values({
        firstName: 'John',
        lastName: 'Kwena',
        telephone: "24398321432141",
        createdAt: new Date(),
        updatedAt: new Date()
      })
      .build();

    await c.query(insertQuery.sql, insertQuery.params);

  });

  // Operation 2: Bulk Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 2: Bulk Inserting user...");

    // // Usage Multible insert
    const insertBulkQuery = userTable.insertQuery()
      .values(
        [
          {
            firstName: 'Linda',
            lastName: 'Zhone',
            telephone: "24398321432142"
          },
          {
            firstName: 'Kakule',
            lastName: 'Bahati',
            telephone: "243983214321413"
          }
        ],
      )
      .build();

      await c.query(insertBulkQuery.sql, insertBulkQuery.params);

  });

  // Operation 3: Insert related data (Simulate a failure for testing rollback)
  // txBuilder.addOperation(async (c) => {
  //     console.log("-> Step 3: Inserting order...");
  //     // Simulate an error condition if needed:
  //     // throw new Error("Simulated database failure!"); 
  //     await c.query('INSERT INTO orders (user_id) VALUES (1)');
  // });

  // Operation 3: Bulk Insert data
  txBuilder.addOperation(async (c) => {
    console.log("-> Step 2: Bulk Inserting user...");

    // // Usage Multible insert
    const insertBulkQuery = orderTable.insertQuery()
      .values(
        [
          {
            quanty: 2,
            price: 200,
            userId: 1,
            createdAt: new Date(),
            updatedAt: new Date()
          },
          {
            quanty: 5,
            price: 600,
            userId: 1,
            createdAt: new Date(),
            updatedAt: new Date()
          }      
        ],
    )
    .build();

    await c.query(insertBulkQuery.sql, insertBulkQuery.params);
        
  });



  // 3. Execute the transaction block
  const result = await txBuilder.execute();
  console.log("✅ Final Result:", result);


} catch (error) {
  console.error("❌ FATAL ERROR: The entire process failed.", error);
}  
```


Example of relationship

```typescript

// Run your schema changes here

// src/database/lakes/tables/user.ts

import type { belongsTo } from "@blm/lakesorm";

/*
* User Table 
*/
@Singleton
@Injectable()
export class UserTable extends BaseModel<User>{

  protected override tableName = 'users';
  // column to encrypt
  protected override encryptedColumns: ColumnNames<User>[] = [];
  // column to hide
  protected override hidden : ColumnNames<User>[] = [];
          
  constructor()
  {
    super('users');
  }

   // add the code below in your table base model

  /**
   * A function that defines the relationship configuration for an Order entity.
   * 
   * @param targetModel The model that the Order relates to (the Order).
   * @returns The relationship configuration object.
   */
  public Orders(): belongsTo<Order> {
    
    return {
      targetModel: new OrderTable(),
      foreignKey: 'userId',
      type: 'one'
    }
  }
    
    
    
} 



// src/controller/user-controller.ts

// add this to your code

const userTable: UserTable = new UserTable();

// user it like this
const usersOrder = await userTable.fromWithBuilder().withOnly(userTable.Orders()).selectAll().get();

console.log(usersOrder[0]);

// result
{
  id: 1,
  firstName: "John",
  lastName: "Kwame",
  telephone: "24398321432141",
  createdAt: 2026-10-10T08:51:27.978Z,
  updatedAt: 2026-10-10T08:51:27.978Z,
  orders: [
    {
      id: 1,
      quanty: 2,
      price: 200,
      total: 400,
      createdAt: 2026-10-10T08:51:27.984Z,
      updatedAt: 2026-10-10T08:51:27.984Z,
      userId: 1,
    }, {
      id: 2,
      quanty: 5,
      price: 600,
      total: 3000,
      createdAt: 2026-10-10T08:51:27.984Z,
      updatedAt: 2026-10-10T08:51:27.984Z,
      userId: 1,
    }
  ],
}
```

Example of Copy Id from another table and Insert

```typescript

const insertSelect = await  orderTable.insertSelectQuery()
            .setSourceTable('user')
            .mapColumn('userId', 'id')
            .value(
                {
                    quanty: 2,
                    price: 1900,
                    createdAt: new Date(),
                    updatedAt: new Date()
                },
            )
            .where('telephone', '=', '24398321432141')
            .save();

consol.log(insertSelect)

// Result of the Insert Select Consol Log
// result from logs
{
  id: 4,
  quanty: 2,
  price: 1900,
  total: 3800,
  createdAt: 2026-10-24T11:56:42.253Z,
  updatedAt: 2026-10-24T11:56:42.253Z,
  userId: 1,
}
```

## Encrypted ids

A model can ask for its id to be stored encrypted. The database then only ever holds ciphertext, while your code keeps working with the real id. `APP_KEY` must be set (32 random bytes, base64-encoded): encrypted ids never use the built-in key, which is public.

List the id in `encryptedIds`, together with any foreign key that points at an encrypted id:

```typescript

// src/database/lakes/tables/user.ts

export interface User {
  readonly id? : string,   // a UUID generated by the ORM
  firstName: string,
}

export class UserTable extends BaseModel<User>{

  protected override encryptedIds: ColumnNames<User>[] = ['id'];

  // ...
}

// src/database/lakes/tables/order.ts

export interface Order {
  readonly id? : string,
  userId: string,
  total: number,
}

export class OrderTable extends BaseModel<Order>{

  // its own id, and the foreign key that points at an encrypted id
  protected override encryptedIds: ColumnNames<Order>[] = ['id', 'userId'];

  // ...
}
```

In the migrations these columns are `TEXT`:

```typescript
.addColumn('id', 'TEXT', { primaryKey: true })
.addColumn('userId', 'TEXT', { foreignKey: {table: 'user', column: 'id'}})
```

Everything else is used as before:

```typescript
// user.id is a UUID generated by the ORM; the database stores it encrypted
const user = await userTable.create({ firstName: 'John' });

await orderTable.create({ userId: user.id, total: 200 });

await userTable.find('id', user.id);
await orderTable.fromQuery().whereIn('userId', [user.id]).get();
await userTable.fromWithBuilder().withOnly(userTable.Orders()).selectAll().get();
```

Inside a transaction, where the queries are built with `.build()`, choose the id first so that both rows can use it:

```typescript
const id = crypto.randomUUID();

const insertUser: BuiltQuery = userTable.createQuery().values({ id, firstName: 'John' }).build();
const insertOrder: BuiltQuery = orderTable.createQuery().values({ userId: id, total: 200 }).build();
```

What to know:

- The same id always encrypts to the same value. That is what keeps lookups, joins and foreign keys working. Someone reading the database can see which rows share an id, and how long the id is, but not the id itself. The UUIDs that the ORM generates all have the same length.
- Only `=`, `!=` and `whereIn` work on an encrypted id. `>`, `<` and `LIKE` throw, and ordering by it is meaningless: order by `createdAt`.
- `APP_KEY` cannot be changed afterwards without encrypting every id, and every foreign key that holds one, again.
- It is for new tables. A table that already has rows with numeric ids cannot simply be switched.
- `getRows()`, and rows returned by `c.query()` in a transaction, are not decrypted.
- A join decrypts only the columns that the model starting the query lists in `encryptedIds`. To filter a join by that model's id, name the table: `where('users.id', '=', id)`, since `id` alone is ambiguous. A filter on an encrypted id of the joined table is not encrypted: filter through that table's own model instead.
- Without `select()`, a join returns the starting table's `id`, `created_at` and `updated_at`; the joined table's columns of the same name are not returned. Select explicit columns when you need them.
- Do not list a column in both `encryptedIds` and `encryptedColumns`.
