// What `testServer` takes by its types: an app, and the database that this
// app's own tests hand in. Its callers know the app's services.

import { describe, expectTypeOf, test } from "vitest";
import type { App } from "../server/app/index";
import { qd, task, taskDefaults, type FakeDb } from "../server/__tests__/fixtures";
import { testServer, type TestApp } from "./index";

const services = [qd.defineService(task, { methods: taskDefaults })] as const;

interface Database {
  readonly db: FakeDb;
  readonly prisma: { readonly untracked: true };
  close(): Promise<void>;
}

declare const app: App<typeof services, Database>;
declare const database: Database;

describe("testServer", () => {
  test("gives the test app of these services", () => {
    expectTypeOf(testServer(app, { database })).toEqualTypeOf<Promise<TestApp<typeof services>>>();
    void testServer(app, { database, strictWarnings: false, peers: true });
  });

  test("wants the whole of the app's database, and nothing the app has said already", () => {
    // @ts-expect-error -- without `prisma`, which the app's sign-in may use
    void testServer(app, { database: { db: database.db, close: database.close } });
    // @ts-expect-error -- none at all
    void testServer(app, {});
    // @ts-expect-error -- the app has them
    void testServer(app, { database, services });
  });
});
