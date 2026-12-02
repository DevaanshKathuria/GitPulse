import { prisma } from "@gitpulse/db";
import {
  getContributorAnalysisQueue,
  getFileParsingQueue,
  getPrAnalysisQueue
} from "@gitpulse/queue";
import {
  CacheKeys,
  cache,
  createLogger,
  detectLanguage,
  errorMessage,
  isObject,
  observeIngestion,
  parseGitHubUrl
} from "@gitpulse/shared";
import { GitHubClient, type GitHubIssue, type GitHubPullRequest } from "./github-client.js";

const logger = createLogger("gitpulse-ingestion");
const MAX_FILE_BYTES = 500 * 1024;

const shouldSkipPath = (filePath: string): boolean => {
  return (
    filePath.startsWith("node_modules/") ||
    filePath.includes("/node_modules/") ||
    filePath.startsWith(".git/") ||
    filePath.startsWith("dist/") ||
    filePath.includes("/dist/") ||
    filePath.startsWith("build/") ||
    filePath.startsWith(".next/") ||
    filePath.includes("/.next/") ||
    filePath.endsWith(".min.js") ||
    filePath.endsWith(".lock") ||
    filePath.endsWith("package-lock.json") ||
    filePath.endsWith("pnpm-lock.yaml")
  );
};

const isBinary = (content: Buffer): boolean => {
  return content.subarray(0, 8_000).includes(0);
};

const isUpdatedSince = (item: { updatedAt: Date | null }, since: Date | undefined): boolean => {
  return since === undefined || item.updatedAt === null || item.updatedAt >= since;
};

export type DeletedFilesCleanup = (fileIds: string[]) => Promise<void>;

export class IngestionService {
  private readonly githubClient: GitHubClient;
  private readonly hasGitHubToken: boolean;
  private readonly onDeleteFiles?: DeletedFilesCleanup;

  public constructor(githubToken = process.env.GITHUB_TOKEN, onDeleteFiles?: DeletedFilesCleanup) {
    this.githubClient = new GitHubClient(githubToken);
    this.hasGitHubToken = (githubToken?.trim().length ?? 0) > 0;
    this.onDeleteFiles = onDeleteFiles;
  }

  public async ingestRepo(
    repoId: string,
    githubUrl: string,
    isIncremental: boolean,
    updateProgress?: (percentage: number) => Promise<void>
  ): Promise<void> {
    let ingestionJobId: string | null = null;
    const startedAt = Date.now();

    const runStep = async <T>(
      step: string,
      progress: number,
      fn: () => Promise<T>,
      countOf: (value: T) => number
    ): Promise<T> => {
      const value = await fn();
      logger.info({ repoId, step, itemCount: countOf(value) }, "ingestion step complete");
      await updateProgress?.(progress);
      return value;
    };

    try {
      const { owner, name } = parseGitHubUrl(githubUrl);
      logger.info({ repoId, step: "start", isIncremental }, "ingestion started");

      await prisma.repository.update({
        where: { id: repoId },
        data: { status: "indexing" }
      });

      const pendingJob = await prisma.ingestionJob.findFirst({
        where: { repoId, status: "pending" },
        orderBy: { createdAt: "desc" }
      });
      const ingestionJob =
        pendingJob === null
          ? await prisma.ingestionJob.create({
              data: {
                repoId,
                status: "running",
                startedAt: new Date(),
                metadata: { isIncremental, stage: "fetching" }
              }
            })
          : await prisma.ingestionJob.update({
              where: { id: pendingJob.id },
              data: {
                status: "running",
                startedAt: new Date(),
                metadata: { isIncremental, stage: "fetching" }
              }
            });
      ingestionJobId = ingestionJob.id;

      const repository = await prisma.repository.findUniqueOrThrow({
        where: { id: repoId }
      });
      const since =
        isIncremental && repository.lastSyncedAt !== null ? repository.lastSyncedAt : undefined;

      const repoMetadata = await runStep(
        "repo_metadata",
        20,
        () => this.githubClient.getRepo(owner, name),
        () => 1
      );

      await runStep(
        "commits",
        35,
        () =>
          this.hasGitHubToken ? this.upsertCommits(repoId, owner, name, since) : Promise.resolve(0),
        (count) => count
      );

      await runStep(
        "pull_requests",
        50,
        () =>
          this.hasGitHubToken
            ? this.upsertPullRequests(repoId, owner, name, since)
            : Promise.resolve(0),
        (count) => count
      );

      await runStep(
        "issues",
        65,
        () =>
          this.hasGitHubToken ? this.upsertIssues(repoId, owner, name, since) : Promise.resolve(0),
        (count) => count
      );

      await runStep(
        "contributors",
        80,
        () =>
          this.hasGitHubToken ? this.upsertContributors(repoId, owner, name) : Promise.resolve(0),
        (count) => count
      );

      const fileCount = await runStep(
        "files",
        90,
        () => this.upsertFiles(repoId, owner, name, repoMetadata.defaultBranch),
        (count) => count
      );

      const fetchedAt = new Date();
      const baseMetadata = isObject(repository.metadata) ? repository.metadata : {};

      await prisma.repository.update({
        where: { id: repoId },
        data: {
          status: fileCount === 0 ? "ready" : "indexing",
          lastSyncedAt: fetchedAt,
          metadata: {
            ...baseMetadata,
            githubId: repoMetadata.id,
            fullName: repoMetadata.fullName,
            defaultBranch: repoMetadata.defaultBranch,
            private: repoMetadata.private,
            description: repoMetadata.description,
            indexedFileCount: fileCount,
            analyticsMode: this.hasGitHubToken ? "full" : "code-only"
          }
        }
      });

      await prisma.ingestionJob.update({
        where: { id: ingestionJobId },
        data: {
          status: fileCount === 0 ? "completed" : "running",
          completedAt: fileCount === 0 ? fetchedAt : null,
          metadata: {
            isIncremental,
            stage: fileCount === 0 ? "completed" : "indexing",
            fileCount
          }
        }
      });

      await Promise.all([
        cache.invalidate(CacheKeys.architecture(repoId)),
        cache.invalidate(CacheKeys.contributors(repoId)),
        cache.invalidate(CacheKeys.busFactor(repoId)),
        cache.invalidate(CacheKeys.repoStats(repoId)),
        cache.invalidatePattern("gitpulse:search:*")
      ]);

      await getContributorAnalysisQueue().add(
        "analyze-contributors",
        { repoId },
        { jobId: `contrib-${repoId}` }
      );

      observeIngestion("completed", Date.now() - startedAt);
      logger.info(
        {
          repoId,
          step: "completed",
          itemCount: fileCount,
          durationMs: Date.now() - startedAt
        },
        "repository fetched; indexing queued"
      );
    } catch (error: unknown) {
      const message = errorMessage(error, "Unknown ingestion error");
      logger.error({ repoId, githubUrl, error: message }, "ingestion failed");

      await prisma.repository.update({
        where: { id: repoId },
        data: { status: "failed" }
      });

      if (ingestionJobId !== null) {
        await prisma.ingestionJob.update({
          where: { id: ingestionJobId },
          data: {
            status: "failed",
            completedAt: new Date(),
            error: message
          }
        });
      }
      observeIngestion("failed", Date.now() - startedAt);
      throw error;
    }
  }

  private async upsertCommits(
    repoId: string,
    owner: string,
    name: string,
    since?: Date
  ): Promise<number> {
    const commits = await this.githubClient.getCommits(owner, name, since);

    for (const commit of commits) {
      await prisma.commit.upsert({
        where: { repoId_sha: { repoId, sha: commit.sha } },
        create: {
          repoId,
          sha: commit.sha,
          message: commit.message,
          author: commit.author,
          timestamp: commit.timestamp,
          filesChanged: commit.filesChanged ?? undefined
        },
        update: {
          message: commit.message,
          author: commit.author,
          timestamp: commit.timestamp,
          filesChanged: commit.filesChanged ?? undefined
        }
      });
    }

    return commits.length;
  }

  private async upsertPullRequests(
    repoId: string,
    owner: string,
    name: string,
    since?: Date
  ): Promise<number> {
    const pullRequests = (await this.githubClient.getPullRequests(owner, name, "all")).filter(
      (pullRequest: GitHubPullRequest) => isUpdatedSince(pullRequest, since)
    );

    const prJobs: Array<{
      name: string;
      data: { repoId: string; prId: string; prNumber: number };
      opts: { jobId: string };
    }> = [];

    for (const pullRequest of pullRequests) {
      const record = await prisma.pullRequest.upsert({
        where: { repoId_number: { repoId, number: pullRequest.number } },
        create: {
          repoId,
          number: pullRequest.number,
          title: pullRequest.title,
          body: pullRequest.body,
          author: pullRequest.author,
          status: pullRequest.status,
          diff: pullRequest.diff,
          metadata: pullRequest.metadata
        },
        update: {
          title: pullRequest.title,
          body: pullRequest.body,
          author: pullRequest.author,
          status: pullRequest.status,
          diff: pullRequest.diff,
          metadata: pullRequest.metadata
        }
      });

      if (record.summary === null || record.riskScore === null) {
        prJobs.push({
          name: "analyze-pr",
          data: { repoId, prId: record.id, prNumber: record.number },
          opts: { jobId: `pr-${repoId}-${record.number}` }
        });
      }
    }

    if (prJobs.length > 0) {
      await getPrAnalysisQueue().addBulk(prJobs);
    }

    return pullRequests.length;
  }

  private async upsertIssues(
    repoId: string,
    owner: string,
    name: string,
    since?: Date
  ): Promise<number> {
    const issues = (await this.githubClient.getIssues(owner, name)).filter((issue: GitHubIssue) =>
      isUpdatedSince(issue, since)
    );

    for (const issue of issues) {
      await prisma.issue.upsert({
        where: { repoId_number: { repoId, number: issue.number } },
        create: {
          repoId,
          number: issue.number,
          title: issue.title,
          body: issue.body,
          labels: issue.labels
        },
        update: {
          title: issue.title,
          body: issue.body,
          labels: issue.labels
        }
      });
    }

    return issues.length;
  }

  private async upsertContributors(repoId: string, owner: string, name: string): Promise<number> {
    const contributors = await this.githubClient.getContributors(owner, name);

    for (const contributor of contributors) {
      await prisma.contributor.upsert({
        where: { repoId_login: { repoId, login: contributor.login } },
        create: {
          repoId,
          login: contributor.login,
          commitCount: contributor.commitCount,
          linesAdded: contributor.linesAdded,
          linesRemoved: contributor.linesRemoved
        },
        update: {
          commitCount: contributor.commitCount,
          linesAdded: contributor.linesAdded,
          linesRemoved: contributor.linesRemoved
        }
      });
    }

    return contributors.length;
  }

  private async upsertFiles(
    repoId: string,
    owner: string,
    name: string,
    branch: string
  ): Promise<number> {
    const archiveFiles = await this.githubClient.downloadRepositoryArchive(
      owner,
      name,
      branch,
      MAX_FILE_BYTES
    );

    const validFiles = archiveFiles.filter(
      (file) => !shouldSkipPath(file.path) && file.size <= MAX_FILE_BYTES && !isBinary(file.content)
    );
    const seenPaths = validFiles.map((file) => file.path);

    const staleFiles = await prisma.codeFile.findMany({
      where: {
        repoId,
        ...(seenPaths.length > 0 ? { path: { notIn: seenPaths } } : {})
      },
      select: { id: true, path: true }
    });

    if (staleFiles.length > 0) {
      const staleIds = staleFiles.map((file) => file.id);
      const stalePaths = staleFiles.map((file) => file.path);

      await this.onDeleteFiles?.(staleIds);
      await prisma.$transaction([
        prisma.codeFile.deleteMany({ where: { id: { in: staleIds } } }),
        prisma.dependencyEdge.deleteMany({
          where: {
            repoId,
            OR: [{ fromFile: { in: stalePaths } }, { toFile: { in: stalePaths } }]
          }
        })
      ]);
    }

    const parseJobs: Array<{
      name: string;
      data: {
        repoId: string;
        fileId: string;
        path: string;
        language: string;
      };
    }> = [];

    for (const file of validFiles) {
      const content = file.content.toString("utf8");
      const language = detectLanguage(file.path);
      const codeFile = await prisma.codeFile.upsert({
        where: { repoId_path: { repoId, path: file.path } },
        create: {
          repoId,
          path: file.path,
          language,
          content,
          lastModified: new Date(),
          indexStatus: "pending"
        },
        update: {
          language,
          content,
          lastModified: new Date(),
          indexedAt: null,
          indexStatus: "pending",
          indexError: null
        }
      });

      parseJobs.push({
        name: "parse-file",
        data: {
          repoId,
          fileId: codeFile.id,
          path: file.path,
          language
        }
      });
    }

    if (parseJobs.length > 0) {
      await getFileParsingQueue().addBulk(parseJobs);
    }

    return parseJobs.length;
  }
}
