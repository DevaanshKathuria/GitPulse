import { describe, expect, it } from "vitest";
import {
  type ASTNodeWithFilePath,
  PRIntelligenceService
} from "../../apps/api/src/services/pr-intelligence.js";

type PullRequest = Parameters<PRIntelligenceService["summarizePR"]>[0];

const makePr = (diff: string): PullRequest => ({
  id: "pr-1",
  repoId: "repo-1",
  number: 42,
  title: "Refactor auth handler",
  body: "Updates token validation",
  author: "dev",
  status: "open",
  diff,
  riskScore: null,
  summary: null,
  metadata: null,
  createdAt: new Date(0),
  updatedAt: new Date(0)
});

describe("PRIntelligenceService", () => {
  it("detects AST-backed removed and renamed exports accurately", () => {
    const diff = [
      "diff --git a/src/auth.ts b/src/auth.ts",
      "-export class LegacySession {",
      "+export class SessionManager {",
      "-export function verifyJwt(token: string) {"
    ].join("\n");

    const astNodes: ASTNodeWithFilePath[] = [
      {
        id: "n1",
        fileId: "f1",
        type: "class",
        name: "LegacySession",
        startLine: 1,
        endLine: 10,
        metadata: null,
        createdAt: new Date(0),
        file: { path: "src/auth.ts" }
      },
      {
        id: "n2",
        fileId: "f1",
        type: "function",
        name: "verifyJwt",
        startLine: 12,
        endLine: 20,
        metadata: null,
        createdAt: new Date(0),
        file: { path: "src/auth.ts" }
      }
    ];

    const service = new PRIntelligenceService("");
    const breaking = service.detectBreakingChanges(diff, astNodes);

    expect(breaking).toContain("Removed exported class: LegacySession");
    expect(breaking).toContain("Removed exported function: verifyJwt");
    expect(breaking).toContain("Renamed class: LegacySession -> SessionManager");
  });

  it("scores risk across critical paths, missing tests, and changed dependencies", async () => {
    const diff = [
      "diff --git a/src/auth/middleware.ts b/src/auth/middleware.ts",
      "+import a from 'pkg-a'",
      "+import b from 'pkg-b'",
      "+import c from 'pkg-c'",
      "+import d from 'pkg-d'"
    ].join("\n");

    const service = new PRIntelligenceService("");
    const pr = makePr(diff);
    const complexity = service.estimateComplexity(diff);
    const deps = await service.detectChangedDeps(diff);
    const risk = await service.scoreRisk(pr, ["src/auth/middleware.ts"], complexity, deps);

    expect(deps.added).toEqual(["pkg-a", "pkg-b", "pkg-c", "pkg-d"]);
    expect(risk).toBe(50);
  });

  it("produces deterministic fallback summary when no LLM key is configured", async () => {
    const service = new PRIntelligenceService("");
    const summary = await service.summarizePR(makePr("diff --git a/a.ts b/a.ts\n+const x = 1;"));
    expect(summary).toContain("Pull request #42");
  });
});
