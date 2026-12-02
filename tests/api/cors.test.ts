import { describe, expect, it } from "vitest";
import { isOriginAllowed, parseAllowedOrigins } from "../../apps/api/src/lib/cors.js";

describe("CORS helpers", () => {
  it("parseAllowedOrigins supports comma-separated configuration", () => {
    const origins = parseAllowedOrigins("http://localhost:3000, https://gitpulse.example.com, ");

    expect([...origins]).toEqual(["http://localhost:3000", "https://gitpulse.example.com"]);
  });

  it("isOriginAllowed accepts explicitly configured origins", () => {
    const origins = new Set(["https://gitpulse.example.com"]);

    expect(isOriginAllowed("https://gitpulse.example.com", origins, false)).toBe(true);
    expect(isOriginAllowed("https://other.example.com", origins, false)).toBe(false);
  });

  it("isOriginAllowed optionally accepts loopback web development ports", () => {
    const origins = new Set<string>();

    expect(isOriginAllowed("http://localhost:3002", origins, true)).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1:4173", origins, true)).toBe(true);
    expect(isOriginAllowed("http://[::1]:3000", origins, true)).toBe(true);
    expect(isOriginAllowed("http://localhost.example.com:3002", origins, true)).toBe(false);
    expect(isOriginAllowed("http://localhost:3002", origins, false)).toBe(false);
  });
});
