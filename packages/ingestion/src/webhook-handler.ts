import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "@gitpulse/db";
import { getPrAnalysisQueue, getRepoIngestionQueue } from "@gitpulse/queue";
import { parseGitHubUrl } from "@gitpulse/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";

interface RequestWithRawBody extends FastifyRequest {
  rawBody?: Buffer | string;
}

interface GitHubWebhookPayload {
  repository?: { html_url?: string };
  pull_request?: {
    number?: number;
    title?: string;
    body?: string | null;
    state?: string;
    user?: { login?: string };
  };
  action?: string;
}

const verifySignature = (rawBody: Buffer, secret: string, signature: string): boolean => {
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);

  return (
    signatureBuffer.length === expectedBuffer.length &&
    timingSafeEqual(signatureBuffer, expectedBuffer)
  );
};

export const githubWebhookPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.post("/webhooks/github", { config: { rawBody: true } }, async (request, reply) => {
    const payload = (request.body ?? {}) as GitHubWebhookPayload;
    const rawHtmlUrl = payload.repository?.html_url;

    if (typeof rawHtmlUrl !== "string" || rawHtmlUrl.length === 0) {
      return reply.status(400).send({ error: "Missing repository payload" });
    }

    let canonicalUrl = rawHtmlUrl;
    try {
      canonicalUrl = parseGitHubUrl(rawHtmlUrl).canonicalUrl;
    } catch {
      return reply.status(400).send({ error: "Invalid repository URL in payload" });
    }

    const repository = await prisma.repository.findUnique({
      where: { githubUrl: canonicalUrl }
    });

    if (repository === null || repository.webhookSecret === null) {
      return reply.status(401).send({ error: "Webhook secret not configured" });
    }

    const signature = request.headers["x-hub-signature-256"];
    const rawBodyValue = (request as RequestWithRawBody).rawBody;
    const rawBody =
      typeof rawBodyValue === "string"
        ? Buffer.from(rawBodyValue)
        : Buffer.isBuffer(rawBodyValue)
          ? rawBodyValue
          : undefined;

    if (
      typeof signature !== "string" ||
      rawBody === undefined ||
      !verifySignature(rawBody, repository.webhookSecret, signature)
    ) {
      return reply.status(401).send({ error: "Invalid signature" });
    }

    const event = request.headers["x-github-event"];

    if (event === "push") {
      await getRepoIngestionQueue().add("ingest-repo", {
        repoId: repository.id,
        githubUrl: repository.githubUrl,
        isIncremental: true
      });
    }

    if (
      event === "pull_request" &&
      (payload.action === "opened" ||
        payload.action === "synchronize" ||
        payload.action === "reopened") &&
      payload.pull_request?.number !== undefined
    ) {
      const prNumber = payload.pull_request.number;
      const prRecord = await prisma.pullRequest.upsert({
        where: { repoId_number: { repoId: repository.id, number: prNumber } },
        create: {
          repoId: repository.id,
          number: prNumber,
          title: payload.pull_request.title ?? `PR #${prNumber}`,
          body: payload.pull_request.body ?? null,
          author: payload.pull_request.user?.login ?? "unknown",
          status: payload.pull_request.state ?? "open"
        },
        update: {
          title: payload.pull_request.title ?? `PR #${prNumber}`,
          body: payload.pull_request.body ?? null,
          author: payload.pull_request.user?.login ?? "unknown",
          status: payload.pull_request.state ?? "open",
          summary: null,
          riskScore: null
        }
      });

      await getPrAnalysisQueue().add(
        "analyze-pr",
        {
          repoId: repository.id,
          prId: prRecord.id,
          prNumber: prRecord.number
        },
        { jobId: `pr-${repository.id}-${prRecord.number}` }
      );
    }

    return reply.status(200).send({ status: "accepted" });
  });
};
