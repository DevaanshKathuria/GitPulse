import { describe, expect, it } from "vitest";
import {
  findMetric,
  parsePrometheusMetrics,
  sumMetric
} from "../../apps/web/src/lib/prometheus.js";

const fixture = `
# HELP gitpulse_search_requests_total Total search requests
# TYPE gitpulse_search_requests_total counter
gitpulse_search_requests_total{strategy="bm25"} 4
gitpulse_search_requests_total{strategy="vector"} 2
process_resident_memory_bytes 104857600
escaped_metric{path="line\\nquote\\"slash\\\\"} 1
`;

describe("Prometheus metrics parser", () => {
  it("parsePrometheusMetrics parses samples, labels, and comments", () => {
    const samples = parsePrometheusMetrics(fixture);

    expect(samples).toHaveLength(4);
    expect(findMetric(samples, "gitpulse_search_requests_total", { strategy: "bm25" })).toBe(4);
    expect(findMetric(samples, "process_resident_memory_bytes")).toBe(104857600);
    expect(findMetric(samples, "escaped_metric", { path: 'line\nquote"slash\\' })).toBe(1);
  });

  it("sumMetric aggregates labeled series", () => {
    const samples = parsePrometheusMetrics(fixture);

    expect(sumMetric(samples, "gitpulse_search_requests_total")).toBe(6);
    expect(sumMetric(samples, "missing_metric")).toBe(0);
  });
});
