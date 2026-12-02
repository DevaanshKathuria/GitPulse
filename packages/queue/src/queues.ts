import {
  createLogger,
  errorMessage,
  getRedisConnection,
  QUEUES,
  type QueueName
} from "@gitpulse/shared";
import { Queue } from "bullmq";
import { defaultJobOptions } from "./config.js";
import type {
  ContributorAnalysisJob,
  EmbeddingJob,
  FileParsingJob,
  PRAnalysisJob,
  RepoIngestionJob
} from "./jobs.js";

export { QUEUES, type QueueName };

const logger = createLogger("gitpulse-queue");
const queues = new Map<QueueName, Queue<object>>();

const getQueue = <TJobData extends object>(queueName: QueueName): Queue<TJobData> => {
  const existingQueue = queues.get(queueName);
  if (existingQueue !== undefined) {
    return existingQueue as unknown as Queue<TJobData>;
  }

  const queue = new Queue<TJobData>(queueName, {
    connection: getRedisConnection(),
    defaultJobOptions
  });

  queue.on("error", (error) => {
    logger.error({ queue: queueName, error: errorMessage(error) }, "queue error");
  });

  queues.set(queueName, queue as unknown as Queue<object>);
  return queue;
};

export const getRepoIngestionQueue = (): Queue<RepoIngestionJob> =>
  getQueue<RepoIngestionJob>(QUEUES.REPO_INGESTION);

export const getFileParsingQueue = (): Queue<FileParsingJob> =>
  getQueue<FileParsingJob>(QUEUES.FILE_PARSING);

export const getEmbeddingGenerationQueue = (): Queue<EmbeddingJob> =>
  getQueue<EmbeddingJob>(QUEUES.EMBEDDING_GENERATION);

export const getPrAnalysisQueue = (): Queue<PRAnalysisJob> =>
  getQueue<PRAnalysisJob>(QUEUES.PR_ANALYSIS);

export const getContributorAnalysisQueue = (): Queue<ContributorAnalysisJob> =>
  getQueue<ContributorAnalysisJob>(QUEUES.CONTRIBUTOR_ANALYSIS);

export const closeQueues = async (): Promise<void> => {
  await Promise.all([...queues.values()].map((queue) => queue.close()));
  queues.clear();
};
