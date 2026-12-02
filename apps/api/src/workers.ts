import {
  getContributorAnalysisQueue,
  getEmbeddingGenerationQueue,
  getFileParsingQueue,
  getPrAnalysisQueue,
  getRepoIngestionQueue,
  isRedisAvailable,
  QUEUES
} from "@gitpulse/queue";
import { createLogger, errorMessage, queueDepth, safeMetric } from "@gitpulse/shared";

const logger = createLogger("gitpulse-worker");

type ManagedWorker = {
  close: () => Promise<void>;
};

let workers: ManagedWorker[] = [];
let queueDepthInterval: NodeJS.Timeout | null = null;

const queueDepthPollSeconds = 30;

const observeQueueDepth = async (): Promise<void> => {
  const queues = [
    [QUEUES.REPO_INGESTION, getRepoIngestionQueue()] as const,
    [QUEUES.FILE_PARSING, getFileParsingQueue()] as const,
    [QUEUES.EMBEDDING_GENERATION, getEmbeddingGenerationQueue()] as const,
    [QUEUES.PR_ANALYSIS, getPrAnalysisQueue()] as const,
    [QUEUES.CONTRIBUTOR_ANALYSIS, getContributorAnalysisQueue()] as const
  ];

  await Promise.all(
    queues.map(async ([name, queue]) => {
      try {
        const waiting = await queue.getWaitingCount();
        safeMetric(() => queueDepth.set({ queue: name }, waiting));
      } catch (error: unknown) {
        logger.debug({ queue: name, error: errorMessage(error) }, "queue depth polling failed");
      }
    })
  );
};

const startQueueDepthPolling = (): void => {
  if (queueDepthInterval !== null) {
    return;
  }

  void observeQueueDepth();
  queueDepthInterval = setInterval(() => {
    void observeQueueDepth();
  }, queueDepthPollSeconds * 1000);
};

export const startWorkers = async (): Promise<boolean> => {
  if (workers.length > 0) {
    return true;
  }

  if (!(await isRedisAvailable())) {
    logger.warn("redis is not reachable; queue workers are disabled");
    return false;
  }

  const [
    { IngestionService, IngestionWorker },
    { FileParsingWorker },
    { CodeIndexer, EmbeddingWorker },
    { PRAnalysisWorker },
    { ContributorAnalysisWorker }
  ] = await Promise.all([
    import("@gitpulse/ingestion"),
    import("@gitpulse/parser"),
    import("@gitpulse/retrieval"),
    import("./workers/pr-analysis-worker.js"),
    import("./workers/contributor-analysis-worker.js")
  ]);

  const codeIndexer = new CodeIndexer();
  const ingestionService = new IngestionService(process.env.GITHUB_TOKEN, (fileIds) =>
    codeIndexer.deleteFiles(fileIds)
  );

  workers = [
    new IngestionWorker(ingestionService),
    new FileParsingWorker(),
    new EmbeddingWorker(codeIndexer),
    new PRAnalysisWorker(),
    new ContributorAnalysisWorker()
  ];
  startQueueDepthPolling();
  logger.info({ workerCount: workers.length }, "queue workers started");
  return true;
};

export const shutdownWorkers = async (): Promise<void> => {
  if (queueDepthInterval !== null) {
    clearInterval(queueDepthInterval);
    queueDepthInterval = null;
  }

  await Promise.all(workers.map((worker) => worker.close()));
  workers = [];
};
