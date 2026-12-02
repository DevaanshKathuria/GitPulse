import { prisma } from "@gitpulse/db";
import {
  type FileParsingJob,
  getEmbeddingGenerationQueue,
  QUEUES,
  WorkerBase
} from "@gitpulse/queue";
import { CacheKeys, cache, detectAstLanguage, errorMessage } from "@gitpulse/shared";
import type { Job } from "bullmq";
import { ParserOrchestrator } from "./parser-orchestrator.js";

export class FileParsingWorker extends WorkerBase<FileParsingJob> {
  private readonly parserOrchestrator: ParserOrchestrator;

  public constructor(parserOrchestrator = new ParserOrchestrator()) {
    super(QUEUES.FILE_PARSING, 5);
    this.parserOrchestrator = parserOrchestrator;
  }

  protected async processJob(job: Job<FileParsingJob>): Promise<void> {
    const codeFile = await prisma.codeFile.findUnique({
      where: { id: job.data.fileId },
      select: {
        id: true,
        path: true,
        content: true
      }
    });

    if (codeFile === null || codeFile.content === null) {
      return;
    }

    const language = detectAstLanguage(codeFile.path);

    if (language !== null) {
      await this.parserOrchestrator.parse(codeFile.id, codeFile.path, codeFile.content, language);
    }

    await getEmbeddingGenerationQueue().add("generate-embeddings", {
      repoId: job.data.repoId,
      fileId: codeFile.id,
      chunkCount: 0
    });
  }

  protected override async onPermanentFailure(
    job: Job<FileParsingJob>,
    error: Error
  ): Promise<void> {
    await prisma.codeFile.updateMany({
      where: { id: job.data.fileId },
      data: {
        indexStatus: "failed",
        indexError: errorMessage(error)
      }
    });

    const pendingCount = await prisma.codeFile.count({
      where: {
        repoId: job.data.repoId,
        indexStatus: "pending"
      }
    });

    if (pendingCount === 0) {
      await prisma.$transaction([
        prisma.repository.update({
          where: { id: job.data.repoId },
          data: { status: "ready" }
        }),
        prisma.ingestionJob.updateMany({
          where: { repoId: job.data.repoId, status: "running" },
          data: { status: "completed", completedAt: new Date() }
        })
      ]);
      await cache.invalidate(CacheKeys.repoStats(job.data.repoId));
    }
  }
}
