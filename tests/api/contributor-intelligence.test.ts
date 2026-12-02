import { describe, expect, it } from "vitest";
import { ContributorIntelligenceService } from "../../apps/api/src/services/contributor-intelligence.js";

describe("ContributorIntelligenceService", () => {
  it("calculateBusFactor counts owners needed to cover half a directory", async () => {
    const ownership = new Map([
      ["src/a.ts", "alice"],
      ["src/b.ts", "alice"],
      ["src/c.ts", "bob"],
      ["src/d.ts", "carol"],
      ["docs/guide.md", "dana"]
    ]);

    const result = await new ContributorIntelligenceService().calculateBusFactor(
      "repo-1",
      ownership
    );

    expect(result.overall).toBe(1);
    expect(result.byDirectory.src?.busFactor).toBe(2);
    expect(result.byDirectory.src?.owners).toEqual(["alice", "bob", "carol"]);
    expect(result.byDirectory.docs?.busFactor).toBe(1);
  });

  it("identifyRisks excludes directories with broad ownership", () => {
    const risks = new ContributorIntelligenceService().identifyRisks({
      api: { busFactor: 1, owners: ["alice"] },
      web: { busFactor: 2, owners: ["bob", "carol"] },
      shared: { busFactor: 4, owners: ["a", "b", "c", "d"] }
    });

    expect(risks.map(({ directory, risk }) => ({ directory, risk }))).toEqual([
      { directory: "api", risk: "critical" },
      { directory: "web", risk: "high" }
    ]);
  });
});
