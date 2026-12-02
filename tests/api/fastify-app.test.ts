import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";

describe("Fastify API app", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp({ enableRateLimit: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("responds ok on GET /health", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("exposes Prometheus metrics on GET /metrics", async () => {
    const response = await app.inject({ method: "GET", url: "/metrics" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toContain("gitpulse_search_requests_total");
  });

  it("serves OpenAPI spec on GET /openapi.json", async () => {
    const response = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(response.statusCode).toBe(200);
    expect(response.json().info.title).toBe("GitPulse API");
  });

  it("returns 400 when POST /api/v1/repos has a non-GitHub URL", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/repos",
      payload: { githubUrl: "https://gitlab.com/owner/repo" }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBeTruthy();
  });

  it("returns 400 when POST /api/v1/search fails Zod validation", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/search",
      payload: { query: "hi", repoId: "repo-1" }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBeTruthy();
  });

  it("returns 404 on unknown routes", async () => {
    const response = await app.inject({ method: "GET", url: "/api/v1/unknown" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "Not found" });
  });

  it("returns 400 when webhook payload misses repository", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      payload: {}
    });
    expect(response.statusCode).toBe(400);
  });
});
