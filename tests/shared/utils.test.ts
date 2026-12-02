import { describe, expect, it } from "vitest";
import {
  CacheKeys,
  createOnce,
  detectAstLanguage,
  detectLanguage,
  parseGitHubUrl,
  QUEUES
} from "../../packages/shared/src/index.js";

describe("@gitpulse/shared utilities", () => {
  it("keeps cache keys and queue names canonical", () => {
    expect(CacheKeys.repoStats("repo-1")).toBe("gitpulse:stats:v2:repo-1");
    expect(QUEUES.REPO_INGESTION).toBe("repo-ingestion");
  });

  it("detects AST and fallback languages consistently", () => {
    expect(detectAstLanguage("src/app.tsx")).toBe("typescript");
    expect(detectAstLanguage("main.py")).toBe("python");
    expect(detectAstLanguage("cmd/api/main.go")).toBe("go");
    expect(detectAstLanguage("README.md")).toBeNull();
    expect(detectLanguage("README.md")).toBe("markdown");
    expect(detectLanguage("Dockerfile")).toBe("dockerfile");
  });

  it("parses and validates GitHub URLs", () => {
    expect(parseGitHubUrl("https://github.com/DevaanshKathuria/GitPulse.git")).toEqual({
      owner: "DevaanshKathuria",
      name: "GitPulse",
      canonicalUrl: "https://github.com/DevaanshKathuria/GitPulse"
    });
    expect(() => parseGitHubUrl("https://gitlab.com/a/b")).toThrow();
  });

  it("createOnce executes initializer only once across concurrent callers", async () => {
    let calls = 0;
    const init = createOnce(async () => {
      calls += 1;
    });

    await Promise.all([init(), init(), init()]);
    expect(calls).toBe(1);
  });
});
