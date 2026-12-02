import { prisma } from "@gitpulse/db";
import { DependencyGraphBuilder } from "@gitpulse/parser";
import {
  getContributorAnalysisQueue,
  getPrAnalysisQueue,
  getRepoIngestionQueue
} from "@gitpulse/queue";
import { CacheKeys, cache, isObject, parseGitHubUrl } from "@gitpulse/shared";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../errors.js";
import { publicRepositorySelect } from "../lib/repository-response.js";
import { ContributorIntelligenceService } from "../services/contributor-intelligence.js";

const architectureCacheTtlSeconds = 60 * 60;
const contributorCacheTtlSeconds = 6 * 60 * 60;
const repoStatsCacheTtlSeconds = 5 * 60;

const graphBuilder = new DependencyGraphBuilder();
const contributorService = new ContributorIntelligenceService();

const repoIdParamsSchema = z.object({
  id: z.string().min(1)
});

const prParamsSchema = z.object({
  id: z.string().min(1),
  prId: z.string().min(1)
});

const contributorActivityParamsSchema = z.object({
  id: z.string().min(1),
  login: z.string().min(1)
});

const createRepoBodySchema = z.object({
  githubUrl: z
    .string()
    .url()
    .refine((value) => {
      try {
        parseGitHubUrl(value);
        return true;
      } catch {
        return false;
      }
    }, "URL must be a valid github.com repository URL")
});

const listPrsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20)
});

const assertRepoExists = async (repoId: string): Promise<void> => {
  const existing = await prisma.repository.findUnique({
    where: { id: repoId },
    select: { id: true }
  });

  if (existing === null) {
    throw new AppError("Repository not found", 404);
  }
};

const breakingChangesFromMetadata = (metadata: unknown): unknown[] => {
  if (!isObject(metadata) || !Array.isArray(metadata.breakingChanges)) {
    return [];
  }

  return metadata.breakingChanges;
};

const ownedFilesCount = (ownedFiles: unknown): number => {
  return Array.isArray(ownedFiles) ? ownedFiles.length : 0;
};

const contributorAnalyticsFromMetadata = (
  metadata: unknown
): {
  overall: number;
  byDirectory: Record<string, { busFactor: number; owners: string[] }>;
  risks: unknown[];
} | null => {
  if (!isObject(metadata) || !isObject(metadata.contributorAnalytics)) {
    return null;
  }

  const analytics = metadata.contributorAnalytics;
  if (
    typeof analytics.overall !== "number" ||
    !isObject(analytics.byDirectory) ||
    !Array.isArray(analytics.risks)
  ) {
    return null;
  }

  return {
    overall: analytics.overall,
    byDirectory: analytics.byDirectory as Record<string, { busFactor: number; owners: string[] }>,
    risks: analytics.risks
  };
};

export const reposPlugin: FastifyPluginAsync = async (fastify) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post(
    "/api/v1/repos",
    {
      schema: {
        body: createRepoBodySchema
      }
    },
    async (request, reply) => {
      const { owner, name, canonicalUrl } = parseGitHubUrl(request.body.githubUrl);
      const existingRepository = await prisma.repository.findUnique({
        where: { githubUrl: canonicalUrl }
      });

      if (existingRepository !== null) {
        return reply.status(200).send({
          id: existingRepository.id,
          status: existingRepository.status,
          reused: true
        });
      }

      const repository = await prisma.repository.create({
        data: {
          githubUrl: canonicalUrl,
          owner,
          name
        }
      });

      await prisma.ingestionJob.create({
        data: {
          repoId: repository.id,
          status: "pending",
          metadata: { source: "api" }
        }
      });

      await getRepoIngestionQueue().add("ingest-repo", {
        repoId: repository.id,
        githubUrl: repository.githubUrl,
        isIncremental: false
      });

      return reply.status(201).send({ id: repository.id });
    }
  );

  app.get("/api/v1/repos", async () => {
    const repositories = await prisma.repository.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        ...publicRepositorySelect,
        ingestionJobs: {
          orderBy: { createdAt: "desc" },
          take: 1
        },
        _count: {
          select: {
            commits: true,
            pullRequests: true,
            issues: true,
            codeFiles: true
          }
        }
      }
    });

    return repositories.map(({ ingestionJobs, _count, ...repository }) => ({
      ...repository,
      commitCount: _count.commits,
      prCount: _count.pullRequests,
      issueCount: _count.issues,
      fileCount: _count.codeFiles,
      latestIngestionJob: ingestionJobs[0] ?? null
    }));
  });

  app.get(
    "/api/v1/repos/:id/architecture",
    { schema: { params: repoIdParamsSchema } },
    async (request) => {
      const repoId = request.params.id;
      await assertRepoExists(repoId);

      return cache.remember(
        CacheKeys.architecture(repoId),
        { ttl: architectureCacheTtlSeconds, staleWhileRevalidate: true },
        async () => {
          const graph = await graphBuilder.buildForRepo(repoId);
          return {
            ...graph,
            stats: {
              totalFiles: graph.nodes.length,
              totalEdges: graph.edges.length,
              circularCount: graph.circularDependencies.length,
              overCoupledCount: graph.overCoupledModules.length,
              unusedCount: graph.unusedFiles.length
            }
          };
        }
      );
    }
  );

  app.get(
    "/api/v1/repos/:id/prs",
    {
      schema: {
        params: repoIdParamsSchema,
        querystring: listPrsQuerySchema
      }
    },
    async (request) => {
      const repoId = request.params.id;
      const { page, limit } = request.query;
      await assertRepoExists(repoId);

      const pullRequests = await prisma.pullRequest.findMany({
        where: { repoId },
        orderBy: [{ riskScore: "desc" }, { updatedAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit
      });

      return {
        page,
        limit,
        items: pullRequests.map((pr) => ({
          id: pr.id,
          number: pr.number,
          title: pr.title,
          author: pr.author,
          status: pr.status,
          riskScore: pr.riskScore,
          summary:
            pr.summary === null || pr.summary.length <= 150
              ? pr.summary
              : `${pr.summary.slice(0, 150)}...`,
          breakingChanges: breakingChangesFromMetadata(pr.metadata)
        }))
      };
    }
  );

  app.get(
    "/api/v1/repos/:id/prs/:prId/intelligence",
    { schema: { params: prParamsSchema } },
    async (request, reply) => {
      const { id: repoId, prId } = request.params;
      const pullRequest = await prisma.pullRequest.findFirst({
        where: { id: prId, repoId }
      });

      if (pullRequest === null) {
        throw new AppError("Pull request not found", 404);
      }

      if (pullRequest.summary === null || pullRequest.riskScore === null) {
        const job = await getPrAnalysisQueue().add(
          "analyze-pr",
          {
            repoId,
            prId: pullRequest.id,
            prNumber: pullRequest.number
          },
          { jobId: `pr-${repoId}-${pullRequest.number}` }
        );
        return reply.status(202).send({
          message: "Analysis queued",
          jobId: job.id ?? null
        });
      }

      return {
        id: pullRequest.id,
        number: pullRequest.number,
        title: pullRequest.title,
        author: pullRequest.author,
        status: pullRequest.status,
        summary: pullRequest.summary,
        riskScore: pullRequest.riskScore,
        breakingChanges: breakingChangesFromMetadata(pullRequest.metadata),
        metadata: pullRequest.metadata
      };
    }
  );

  app.get(
    "/api/v1/repos/:id/contributors",
    { schema: { params: repoIdParamsSchema } },
    async (request) => {
      const repoId = request.params.id;
      await assertRepoExists(repoId);

      return cache.remember(
        CacheKeys.contributors(repoId),
        { ttl: contributorCacheTtlSeconds, staleWhileRevalidate: true },
        async () => {
          const contributors = await prisma.contributor.findMany({
            where: { repoId },
            orderBy: { commitCount: "desc" }
          });

          return contributors.map((contributor) => ({
            login: contributor.login,
            commitCount: contributor.commitCount,
            linesAdded: contributor.linesAdded,
            linesRemoved: contributor.linesRemoved,
            ownedFilesCount: ownedFilesCount(contributor.ownedFiles)
          }));
        }
      );
    }
  );

  app.get(
    "/api/v1/repos/:id/bus-factor",
    { schema: { params: repoIdParamsSchema } },
    async (request, reply) => {
      const repoId = request.params.id;
      const cacheKey = CacheKeys.busFactor(repoId);
      const cached = await cache.get<unknown>(cacheKey);
      if (cached !== null) {
        return cached;
      }

      const repository = await prisma.repository.findUnique({
        where: { id: repoId },
        select: { metadata: true }
      });

      if (repository === null) {
        throw new AppError("Repository not found", 404);
      }

      const analytics = contributorAnalyticsFromMetadata(repository.metadata);
      if (analytics === null) {
        const job = await getContributorAnalysisQueue().add(
          "analyze-contributors",
          { repoId },
          { jobId: `contrib-${repoId}` }
        );
        return reply.status(202).send({
          message: "Analysis queued",
          jobId: job.id ?? null
        });
      }

      await cache.set(cacheKey, analytics, {
        ttl: contributorCacheTtlSeconds,
        staleWhileRevalidate: true
      });
      return analytics;
    }
  );

  app.get(
    "/api/v1/repos/:id/contributors/:login/activity",
    { schema: { params: contributorActivityParamsSchema } },
    async (request) => {
      const { id: repoId, login } = request.params;
      await assertRepoExists(repoId);
      return contributorService.getActivityTrends(repoId, login);
    }
  );

  app.get("/api/v1/repos/:id", { schema: { params: repoIdParamsSchema } }, async (request) => {
    const repoId = request.params.id;
    return cache.remember(
      CacheKeys.repoStats(repoId),
      { ttl: repoStatsCacheTtlSeconds, staleWhileRevalidate: true },
      async () => {
        const repository = await prisma.repository.findUnique({
          where: { id: repoId },
          select: {
            ...publicRepositorySelect,
            ingestionJobs: {
              orderBy: { createdAt: "desc" },
              take: 1
            },
            _count: {
              select: {
                commits: true,
                pullRequests: true,
                issues: true,
                codeFiles: true
              }
            }
          }
        });

        if (repository === null) {
          throw new AppError("Repository not found", 404);
        }

        const { ingestionJobs, _count, ...publicRepository } = repository;
        return {
          ...publicRepository,
          commitCount: _count.commits,
          prCount: _count.pullRequests,
          issueCount: _count.issues,
          fileCount: _count.codeFiles,
          latestIngestionJob: ingestionJobs[0] ?? null
        };
      }
    );
  });

  app.post(
    "/api/v1/repos/:id/sync",
    { schema: { params: repoIdParamsSchema } },
    async (request, reply) => {
      const repoId = request.params.id;
      const repository = await prisma.repository.findUnique({
        where: { id: repoId }
      });

      if (repository === null) {
        throw new AppError("Repository not found", 404);
      }

      await prisma.$transaction([
        prisma.repository.update({
          where: { id: repoId },
          data: { status: "pending" }
        }),
        prisma.ingestionJob.create({
          data: {
            repoId,
            status: "pending",
            metadata: { source: "sync" }
          }
        })
      ]);

      await Promise.all([
        cache.invalidate(CacheKeys.repoStats(repoId)),
        cache.invalidate(CacheKeys.architecture(repoId)),
        cache.invalidate(CacheKeys.contributors(repoId)),
        cache.invalidate(CacheKeys.busFactor(repoId))
      ]);

      await getRepoIngestionQueue().add("ingest-repo", {
        repoId: repository.id,
        githubUrl: repository.githubUrl,
        isIncremental: true
      });

      return reply.status(202).send({ status: "queued" });
    }
  );
};
