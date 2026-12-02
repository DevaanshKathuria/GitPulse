import { describe, expect, it } from "vitest";
import { publicRepositorySelect } from "../../apps/api/src/lib/repository-response.js";

describe("publicRepositorySelect", () => {
  it("never selects the webhook secret", () => {
    expect("webhookSecret" in publicRepositorySelect).toBe(false);
    expect(Object.keys(publicRepositorySelect).sort()).toEqual([
      "createdAt",
      "githubUrl",
      "id",
      "lastSyncedAt",
      "metadata",
      "name",
      "owner",
      "status",
      "updatedAt"
    ]);
  });
});
