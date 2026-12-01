import { describe, expect, it, vi } from "vitest";
import type { TableClient } from "@azure/data-tables";
import { TableStore } from "./tableStore.js";

describe("TableStore", () => {
  it("drops the older row instead of keeping it when a new value is too large to store", async () => {
    const upsertEntity = vi.fn(async () => ({}));
    const deleteEntity = vi.fn(async () => { throw new Error("not found"); });
    const store = new TableStore({ upsertEntity, deleteEntity } as unknown as TableClient);
    await store.set("k", { value: "x".repeat(40_000), expiresAt: 1, storedAt: 0 });
    expect(upsertEntity).not.toHaveBeenCalled();
    expect(deleteEntity).toHaveBeenCalledTimes(1);
    await store.set("k", { value: "small", expiresAt: 1, storedAt: 0 });
    expect(upsertEntity).toHaveBeenCalledTimes(1);
  });
});
