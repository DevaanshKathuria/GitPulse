import { createHash } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AST_LANGUAGES, type AstLanguage } from "./constants.js";

const astLanguageSet = new Set<string>(AST_LANGUAGES);

const extensionLanguageMap: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".md": "markdown",
  ".mdx": "markdown",
  ".json": "json",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "toml",
  ".sql": "sql",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".css": "css",
  ".scss": "css",
  ".html": "html",
  ".txt": "text",
  ".prisma": "prisma"
};

export interface ParsedGitHubUrl {
  owner: string;
  name: string;
  canonicalUrl: string;
}

export const detectLanguage = (filePath: string): string => {
  const base = path.posix.basename(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return "dockerfile";
  }

  const extension = path.posix.extname(filePath).toLowerCase();
  return extensionLanguageMap[extension] ?? "unknown";
};

export const detectAstLanguage = (filePath: string): AstLanguage | null => {
  const language = detectLanguage(filePath);
  return astLanguageSet.has(language) ? (language as AstLanguage) : null;
};

export const isAstLanguage = (language: string): language is AstLanguage => {
  return astLanguageSet.has(language);
};

export const parseGitHubUrl = (githubUrl: string): ParsedGitHubUrl => {
  const url = new URL(githubUrl);

  if (url.hostname !== "github.com") {
    throw new Error("Repository URL must be on github.com");
  }

  const [owner, rawName] = url.pathname.split("/").filter(Boolean);
  const name = rawName?.replace(/\.git$/, "");

  if (owner === undefined || name === undefined || owner.length === 0 || name.length === 0) {
    throw new Error("Repository URL must include owner and repository name");
  }

  return {
    owner,
    name,
    canonicalUrl: `https://github.com/${owner}/${name}`
  };
};

export const hashText = (content: string): string => {
  return createHash("sha256").update(content).digest("hex");
};

export const stablePointId = (content: string): string => {
  const hash = createHash("md5").update(content).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32)
  ].join("-");
};

export const isObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const errorMessage = (error: unknown, fallback = "Unknown error"): string => {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name;
  }

  return typeof error === "string" && error.length > 0 ? error : fallback;
};

export const toJsonSafe = <T>(value: unknown): T => {
  return JSON.parse(JSON.stringify(value)) as T;
};

export const sleep = async (milliseconds: number): Promise<void> => {
  if (milliseconds > 0) {
    await delay(milliseconds);
  }
};

export const createOnce = (operation: () => Promise<void>): (() => Promise<void>) => {
  let completed = false;
  let inflight: Promise<void> | null = null;

  return async (): Promise<void> => {
    if (completed) {
      return;
    }

    inflight ??= operation();

    try {
      await inflight;
      completed = true;
    } finally {
      inflight = null;
    }
  };
};
