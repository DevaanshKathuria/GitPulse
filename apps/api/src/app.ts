import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import { githubWebhookPlugin } from "@gitpulse/ingestion";
import { createLogger, errorMessage, register } from "@gitpulse/shared";
import Fastify, { type FastifyInstance } from "fastify";
import rawBody from "fastify-raw-body";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler
} from "fastify-type-provider-zod";
import { AppError } from "./errors.js";
import { isOriginAllowed, parseAllowedOrigins } from "./lib/cors.js";
import { reposPlugin } from "./routes/repos.js";
import { searchPlugin } from "./routes/search.js";

const logger = createLogger("gitpulse-api");

export interface BuildAppOptions {
  enableRateLimit?: boolean;
}

export const buildApp = async (options: BuildAppOptions = {}): Promise<FastifyInstance> => {
  const app = Fastify({
    logger: false
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const allowedOrigins = parseAllowedOrigins(
    process.env.WEB_URL ?? "http://localhost:3000,http://127.0.0.1:3000"
  );
  const allowLoopbackOrigins = process.env.ALLOW_LOCAL_WEB_ORIGINS === "true";

  await app.register(cors, {
    origin: (origin, callback) => {
      if (origin === undefined || isOriginAllowed(origin, allowedOrigins, allowLoopbackOrigins)) {
        callback(null, true);
        return;
      }
      callback(new AppError("Origin not allowed", 403), false);
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type"]
  });

  await app.register(rawBody, {
    field: "rawBody",
    global: false,
    encoding: false,
    runFirst: true
  });

  if (options.enableRateLimit !== false) {
    const max = Number(process.env.RATE_LIMIT_MAX ?? "120");
    await app.register(rateLimit, {
      max: Number.isInteger(max) && max > 0 ? max : 120,
      timeWindow: "1 minute",
      allowList: (request) => request.url === "/health" || request.url === "/metrics"
    });
  }

  await app.register(swagger, {
    openapi: {
      info: {
        title: "GitPulse API",
        version: "1.0.0",
        description:
          "API for repository ingestion, code retrieval, architecture analysis, PR intelligence, and contributor analytics."
      }
    },
    transform: jsonSchemaTransform
  });

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/metrics", async (_request, reply) => {
    reply.header("Content-Type", register.contentType);
    return reply.status(200).send(await register.metrics());
  });

  app.get("/openapi.json", async () => app.swagger());

  await app.register(reposPlugin);
  await app.register(searchPlugin);
  await app.register(githubWebhookPlugin);

  app.setNotFoundHandler(async (_request, reply) => {
    return reply.status(404).send({ error: "Not found" });
  });

  app.setErrorHandler(async (error, _request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const firstIssue = error.validation[0];
      return reply.status(400).send({
        error: firstIssue?.message ?? "Invalid request"
      });
    }

    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: error.message });
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (statusCode >= 500) {
      logger.error({ statusCode, error: errorMessage(error) }, "api request failed");
      return reply.status(500).send({ error: "Internal server error" });
    }

    return reply.status(statusCode).send({
      error: errorMessage(error, "Request failed")
    });
  });

  return app;
};
