import { Counter, collectDefaultMetrics, Gauge, Histogram, register } from "prom-client";

const defaultMetricsSymbol = Symbol.for("gitpulse.defaultMetricsCollected");
const globalState = globalThis as typeof globalThis & Record<symbol, boolean | undefined>;

if (!globalState[defaultMetricsSymbol]) {
  collectDefaultMetrics({ register });
  globalState[defaultMetricsSymbol] = true;
}

const getCounter = (name: string, help: string, labelNames: string[] = []): Counter<string> => {
  return (
    (register.getSingleMetric(name) as Counter<string> | undefined) ??
    new Counter({ name, help, labelNames })
  );
};

const getGauge = (name: string, help: string, labelNames: string[] = []): Gauge<string> => {
  return (
    (register.getSingleMetric(name) as Gauge<string> | undefined) ??
    new Gauge({ name, help, labelNames })
  );
};

const getHistogram = (
  name: string,
  help: string,
  buckets: number[],
  labelNames: string[] = []
): Histogram<string> => {
  return (
    (register.getSingleMetric(name) as Histogram<string> | undefined) ??
    new Histogram({ name, help, buckets, labelNames })
  );
};

export const safeMetric = (operation: () => void): void => {
  try {
    operation();
  } catch {
    // Metrics are best-effort and must never break primary workflows.
  }
};

export const ingestionJobsTotal = getCounter(
  "gitpulse_ingestion_jobs_total",
  "Total ingestion jobs",
  ["status"]
);

export const ingestionDurationSeconds = getHistogram(
  "gitpulse_ingestion_duration_seconds",
  "Ingestion duration",
  [1, 5, 10, 30, 60, 120, 300]
);

export const searchLatencySeconds = getHistogram(
  "gitpulse_search_latency_seconds",
  "Search latency",
  [0.1, 0.25, 0.5, 1, 2, 5],
  ["strategy"]
);

export const searchRequestsTotal = getCounter(
  "gitpulse_search_requests_total",
  "Total search requests",
  ["strategy"]
);

export const cacheHitsTotal = getCounter("gitpulse_cache_hits_total", "Cache hits", ["key_type"]);

export const cacheMissesTotal = getCounter("gitpulse_cache_misses_total", "Cache misses", [
  "key_type"
]);

export const queueDepth = getGauge("gitpulse_queue_depth", "Current queue depth", ["queue"]);

export const workerJobDuration = getHistogram(
  "gitpulse_worker_job_duration_seconds",
  "Worker job duration",
  [0.5, 1, 5, 10, 30, 60],
  ["queue", "status"]
);

export const embeddingBatchesTotal = getCounter(
  "gitpulse_embedding_batches_total",
  "Embedding API batches processed"
);

export const observeSearch = (strategy: string, latencyMs: number): void => {
  safeMetric(() => {
    searchRequestsTotal.inc({ strategy });
    searchLatencySeconds.observe({ strategy }, latencyMs / 1000);
  });
};

export const observeIngestion = (status: string, durationMs: number): void => {
  safeMetric(() => {
    ingestionJobsTotal.inc({ status });
    ingestionDurationSeconds.observe(durationMs / 1000);
  });
};

export const observeCacheHit = (keyType: string): void => {
  safeMetric(() => cacheHitsTotal.inc({ key_type: keyType }));
};

export const observeCacheMiss = (keyType: string): void => {
  safeMetric(() => cacheMissesTotal.inc({ key_type: keyType }));
};

export { register };
