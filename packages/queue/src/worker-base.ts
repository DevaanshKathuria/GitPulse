import {
  createLogger,
  errorMessage,
  getRedisConnection,
  type Logger,
  type QueueName,
  safeMetric,
  workerJobDuration
} from "@gitpulse/shared";
import { type Job, Worker } from "bullmq";

const logger = createLogger("gitpulse-queue");

export abstract class WorkerBase<TJobData extends object> {
  protected readonly worker: Worker<TJobData>;
  protected readonly logger: Logger = logger;

  protected constructor(queueName: QueueName, concurrency: number) {
    this.worker = new Worker<TJobData>(queueName, async (job) => this.runJob(job), {
      connection: getRedisConnection(),
      concurrency
    });

    this.worker.on("failed", (job, error) => {
      this.logger.error(
        {
          queue: queueName,
          jobId: job?.id,
          error: errorMessage(error)
        },
        "job failed"
      );

      if (job !== undefined) {
        const maxAttempts = job.opts.attempts ?? 1;
        if (job.attemptsMade >= maxAttempts) {
          void this.onPermanentFailure(job, error).catch((hookError: unknown) => {
            this.logger.error(
              { queue: queueName, jobId: job.id, error: errorMessage(hookError) },
              "permanent failure handler threw"
            );
          });
        }
      }
    });

    this.worker.on("error", (error) => {
      this.logger.error({ queue: queueName, error: errorMessage(error) }, "worker error");
    });
  }

  public async close(): Promise<void> {
    await this.worker.close();
  }

  protected abstract processJob(job: Job<TJobData>): Promise<void>;

  protected async onPermanentFailure(_job: Job<TJobData>, _error: Error): Promise<void> {}

  private async runJob(job: Job<TJobData>): Promise<void> {
    const startedAt = Date.now();

    this.logger.info(
      {
        queue: job.queueName,
        jobId: job.id,
        name: job.name,
        attempt: job.attemptsMade + 1
      },
      "job started"
    );

    try {
      await this.processJob(job);
      const durationMs = Date.now() - startedAt;
      safeMetric(() =>
        workerJobDuration.observe({ queue: job.queueName, status: "success" }, durationMs / 1000)
      );
      this.logger.info({ queue: job.queueName, jobId: job.id, durationMs }, "job completed");
    } catch (error: unknown) {
      const durationMs = Date.now() - startedAt;
      safeMetric(() =>
        workerJobDuration.observe({ queue: job.queueName, status: "failure" }, durationMs / 1000)
      );
      this.logger.error(
        {
          queue: job.queueName,
          jobId: job.id,
          durationMs,
          error: errorMessage(error)
        },
        "job failed during processing"
      );
      throw error;
    }
  }
}
