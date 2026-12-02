export type RepoStatus = "pending" | "indexing" | "ready" | "failed" | string;
export type SearchStrategy = "hybrid" | "vector" | "bm25";

export interface IngestionJob {
  id: string;
  repoId: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
  createdAt: string;
}

export interface Repository {
  id: string;
  githubUrl: string;
  owner: string;
  name: string;
  status: RepoStatus;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  latestIngestionJob?: IngestionJob | null;
  commitCount?: number;
  prCount?: number;
  issueCount?: number;
  fileCount?: number;
}

export interface SearchResult {
  chunkId: string;
  fileId: string;
  filePath: string;
  language: string;
  functionName?: string;
  content: string;
  score: number;
  startLine?: number;
  endLine?: number;
  strategy: string;
}

export interface SearchResponse {
  results: SearchResult[];
  strategy: SearchStrategy;
  latencyMs: number;
  cached: boolean;
}

export interface ArchitectureGraph {
  nodes: Array<{
    id: string;
    path: string;
    functionCount: number;
    importCount: number;
    dependentCount: number;
    couplingScore: number;
  }>;
  edges: Array<{ from: string; to: string; type: string }>;
  circularDependencies: string[][];
  overCoupledModules: Array<{
    path: string;
    dependentCount: number;
    couplingScore: number;
  }>;
  couplingScores: Array<{
    path: string;
    fanIn: number;
    fanOut: number;
    score: number;
  }>;
  unusedFiles: string[];
  deadCodeCandidates: Array<{
    filePath: string;
    exportedSymbols: string[];
  }>;
  stats: {
    totalFiles: number;
    totalEdges: number;
    circularCount: number;
    overCoupledCount: number;
    unusedCount: number;
  };
}

export interface PullRequestSummary {
  id: string;
  number: number;
  title: string;
  author: string;
  status: string;
  riskScore: number | null;
  summary: string | null;
  breakingChanges: unknown[];
}

export interface PullRequestIntelligence {
  id: string;
  number: number;
  title: string;
  author: string;
  status: string;
  summary: string | null;
  riskScore: number | null;
  breakingChanges?: unknown[];
  metadata: unknown;
}

export interface PullRequestList {
  page: number;
  limit: number;
  items: PullRequestSummary[];
}

export interface Contributor {
  login: string;
  commitCount: number;
  linesAdded: number;
  linesRemoved: number;
  ownedFilesCount: number;
}

export interface ActivityTrend {
  week: string;
  commits: number;
}

export interface BusFactor {
  overall: number;
  byDirectory: Record<string, { busFactor: number; owners: string[] }>;
  risks: Array<{
    directory: string;
    risk: "critical" | "high" | "medium";
    reason: string;
  }>;
}

const baseUrl = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/$/, "");

async function fetchApi<T>(path: string, init?: RequestInit, asText = false): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
        ...init?.headers
      },
      cache: "no-store"
    });
  } catch {
    throw new Error(
      "Unable to reach the GitPulse API. Check that it is running and allows connections from this page."
    );
  }

  if (!response.ok) {
    let message = `API request failed (${response.status}).`;

    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error.length > 0) {
        message = body.error;
      }
    } catch {
      // Preserve HTTP status message for non-JSON responses.
    }

    throw new Error(message);
  }

  if (asText) {
    return (await response.text()) as unknown as T;
  }

  return (await response.json()) as T;
}

export const rawMetricsUrl = `${baseUrl}/metrics`;

export const api = {
  metrics: () => fetchApi<string>("/metrics", undefined, true),
  listRepos: () => fetchApi<Repository[]>("/api/v1/repos"),
  getRepo: (repoId: string) => fetchApi<Repository>(`/api/v1/repos/${repoId}`),
  createRepo: (githubUrl: string) =>
    fetchApi<{ id: string }>("/api/v1/repos", {
      method: "POST",
      body: JSON.stringify({ githubUrl })
    }),
  syncRepo: (repoId: string) =>
    fetchApi<{ status: string }>(`/api/v1/repos/${repoId}/sync`, {
      method: "POST"
    }),
  search: (input: {
    query: string;
    repoId: string;
    strategy: SearchStrategy;
    filters?: { language?: string; filePattern?: string };
    topK?: number;
  }) =>
    fetchApi<SearchResponse>("/api/v1/search", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  architecture: (repoId: string) =>
    fetchApi<ArchitectureGraph>(`/api/v1/repos/${repoId}/architecture`),
  pullRequests: (repoId: string) => fetchApi<PullRequestList>(`/api/v1/repos/${repoId}/prs`),
  pullRequestIntelligence: (repoId: string, prId: string) =>
    fetchApi<PullRequestIntelligence | { message: string; jobId?: string }>(
      `/api/v1/repos/${repoId}/prs/${prId}/intelligence`
    ),
  contributors: (repoId: string) => fetchApi<Contributor[]>(`/api/v1/repos/${repoId}/contributors`),
  contributorActivity: (repoId: string, login: string) =>
    fetchApi<ActivityTrend[]>(
      `/api/v1/repos/${repoId}/contributors/${encodeURIComponent(login)}/activity`
    ),
  busFactor: (repoId: string) =>
    fetchApi<BusFactor | { message: string; jobId?: string }>(`/api/v1/repos/${repoId}/bus-factor`)
};
