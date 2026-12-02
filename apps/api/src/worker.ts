import "dotenv/config";
import { closeQueues } from "@gitpulse/queue";
import { closeRedis, createLogger } from "@gitpulse/shared";
import { shutdownWorkers, startWorkers } from "./workers.js";

const logger = createLogger("gitpulse-worker");

const started = await startWorkers();
if (!started) {
  logger.error("worker process exited because Redis is unreachable");
  process.exit(1);
}

const shutdown = async (): Promise<void> => {
  logger.info("shutting down worker process");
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
