import "dotenv/config";
import { closeQueues } from "@gitpulse/queue";
import { closeRedis, createLogger } from "@gitpulse/shared";
import { buildApp } from "./app.js";
import { shutdownWorkers, startWorkers } from "./workers.js";

const logger = createLogger("gitpulse-api");
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "0.0.0.0";
const embeddedWorkers = process.env.EMBEDDED_WORKERS === "true";

const app = await buildApp();
await app.listen({ port, host });

if (embeddedWorkers) {
  await startWorkers();
}

logger.info({ port, host, embeddedWorkers }, "api server listening");

const shutdown = async (): Promise<void> => {
  await app.close();
  await shutdownWorkers();
  await closeQueues();
  await closeRedis();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
