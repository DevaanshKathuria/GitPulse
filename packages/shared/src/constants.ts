export const QUEUES = {
  REPO_INGESTION: "repo-ingestion",
  FILE_PARSING: "file-parsing",
  EMBEDDING_GENERATION: "embedding-generation",
  PR_ANALYSIS: "pr-analysis",
  CONTRIBUTOR_ANALYSIS: "contributor-analysis"
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const JOB_STATUSES = {
  PENDING: "pending",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed"
} as const;

export const REPOSITORY_STATUSES = {
  PENDING: "pending",
  INDEXING: "indexing",
  READY: "ready",
  FAILED: "failed"
} as const;

export const AST_LANGUAGES = ["typescript", "javascript", "python", "go"] as const;
export type AstLanguage = (typeof AST_LANGUAGES)[number];

export const SEARCH_STRATEGIES = ["bm25", "vector", "hybrid"] as const;
export type SearchStrategy = (typeof SEARCH_STRATEGIES)[number];

export const CacheKeys = {
  architecture: (repoId: string) => `gitpulse:arch:${repoId}`,
  contributors: (repoId: string) => `gitpulse:contrib:${repoId}`,
  busFactor: (repoId: string) => `gitpulse:busf:${repoId}`,
  search: (queryHash: string) => `gitpulse:search:${queryHash}`,
  embedding: (contentHash: string) => `gitpulse:emb:${contentHash}`,
  repoStats: (repoId: string) => `gitpulse:stats:v2:${repoId}`
} as const;
