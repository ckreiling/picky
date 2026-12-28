import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { describe, expect, it } from "vitest";

// The agent library targets Node's SQLite. This is its own test suite for a
// storage backend, run under Bun, so a Bun upgrade that breaks it shows up here.
registerStorageConformance({ describe, expect, it }, "SQLite under Bun", (use) =>
  openNodeSqliteStorage(":memory:").then((storage) =>
    use(storage).finally(() => storage.close(BACKGROUND_CONTEXT)),
  ),
);
