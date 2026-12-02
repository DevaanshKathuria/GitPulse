import path from "node:path";
import { prisma } from "@gitpulse/db";

const OVER_COUPLED_THRESHOLD = 15;

export interface OverCoupledModule {
  path: string;
  dependentCount: number;
  couplingScore: number;
}

export interface ModuleCouplingScore {
  path: string;
  fanIn: number;
  fanOut: number;
  score: number;
}

export interface DeadCodeCandidate {
  filePath: string;
  exportedSymbols: string[];
}

export interface DependencyGraph {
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
  overCoupledModules: OverCoupledModule[];
  couplingScores: ModuleCouplingScore[];
  unusedFiles: string[];
  deadCodeCandidates: DeadCodeCandidate[];
}

const entryPointNames = new Set([
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "main.ts",
  "main.py",
  "main.go",
  "app.ts",
  "server.ts",
  "worker.ts",
  "page.tsx",
  "layout.tsx",
  "loading.tsx",
  "error.tsx",
  "not-found.tsx",
  "route.ts",
  "__init__.py"
]);

const normalizePath = (filePath: string): string => path.posix.normalize(filePath);

const isEntryPoint = (filePath: string): boolean => {
  const base = path.posix.basename(filePath).toLowerCase();
  if (entryPointNames.has(base)) {
    return true;
  }

  return (
    base.includes(".test.") ||
    base.includes(".spec.") ||
    base.includes(".config.") ||
    filePath.startsWith("tests/")
  );
};

export const detectCircularDependencies = (
  edges: Array<{ from: string; to: string }>
): string[][] => {
  const adjacency = new Map<string, string[]>();

  for (const edge of edges) {
    const from = normalizePath(edge.from);
    const to = normalizePath(edge.to);
    adjacency.set(from, [...(adjacency.get(from) ?? []), to]);
    adjacency.set(to, adjacency.get(to) ?? []);
  }

  const visited = new Set<string>();
  const stack = new Set<string>();
  const pathStack: string[] = [];
  const cycles = new Map<string, string[]>();

  const visit = (node: string): void => {
    visited.add(node);
    stack.add(node);
    pathStack.push(node);

    for (const next of adjacency.get(node) ?? []) {
      if (!visited.has(next)) {
        visit(next);
        continue;
      }

      if (!stack.has(next)) {
        continue;
      }

      const cycleStart = pathStack.indexOf(next);
      const cycle = [...pathStack.slice(cycleStart), next];
      const key = [...new Set(cycle)].sort().join("::");
      cycles.set(key, cycle);
    }

    stack.delete(node);
    pathStack.pop();
  };

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) {
      visit(node);
    }
  }

  return [...cycles.values()];
};

export interface GraphInput {
  codeFiles: Array<{ id: string; path: string }>;
  astNodes: Array<{ fileId: string; type: string; name: string | null }>;
  dependencyEdges: Array<{ fromFile: string; toFile: string; type: string }>;
}

export const computeDependencyGraph = ({
  codeFiles,
  astNodes,
  dependencyEdges
}: GraphInput): DependencyGraph => {
  const functionCounts = new Map<string, number>();
  const exportedByFileId = new Map<string, string[]>();
  const importCounts = new Map<string, number>();
  const incomingSources = new Map<string, Set<string>>();
  const incomingAll = new Set<string>();

  for (const astNode of astNodes) {
    if (astNode.type === "function") {
      functionCounts.set(astNode.fileId, (functionCounts.get(astNode.fileId) ?? 0) + 1);
    }

    if (astNode.type === "export" && astNode.name !== null) {
      exportedByFileId.set(astNode.fileId, [
        ...(exportedByFileId.get(astNode.fileId) ?? []),
        astNode.name
      ]);
    }
  }

  const importEdges = dependencyEdges.filter((edge) => edge.type === "import");

  for (const edge of importEdges) {
    const from = normalizePath(edge.fromFile);
    const to = normalizePath(edge.toFile);
    importCounts.set(from, (importCounts.get(from) ?? 0) + 1);
    incomingAll.add(to);
    const dependents = incomingSources.get(to) ?? new Set<string>();
    dependents.add(from);
    incomingSources.set(to, dependents);
  }

  for (const edge of dependencyEdges) {
    incomingAll.add(normalizePath(edge.toFile));
  }

  const couplingScores: ModuleCouplingScore[] = codeFiles
    .map((file) => {
      const normalized = normalizePath(file.path);
      const fanIn = incomingSources.get(normalized)?.size ?? 0;
      const fanOut = importCounts.get(normalized) ?? 0;
      const total = fanIn + fanOut;
      const instability = total === 0 ? 0 : Number((fanOut / total).toFixed(2));
      return {
        path: file.path,
        fanIn,
        fanOut,
        score: Number((fanIn * (1 + instability)).toFixed(2))
      };
    })
    .sort((left, right) => right.fanIn - left.fanIn || right.score - left.score);

  const couplingByPath = new Map(couplingScores.map((item) => [item.path, item]));

  const overCoupledModules: OverCoupledModule[] = couplingScores
    .filter((entry) => entry.fanIn > OVER_COUPLED_THRESHOLD)
    .map((entry) => ({
      path: entry.path,
      dependentCount: entry.fanIn,
      couplingScore: entry.score
    }));

  const deadCodeCandidates: DeadCodeCandidate[] = [];
  const unusedFiles: string[] = [];

  for (const file of codeFiles) {
    const normalized = normalizePath(file.path);
    if (incomingAll.has(normalized) || isEntryPoint(normalized)) {
      continue;
    }

    const exportedSymbols = [...new Set(exportedByFileId.get(file.id) ?? [])];
    if (exportedSymbols.length > 0) {
      deadCodeCandidates.push({
        filePath: normalized,
        exportedSymbols
      });
    }
    unusedFiles.push(normalized);
  }

  return {
    nodes: codeFiles.map((file) => {
      const metrics = couplingByPath.get(file.path);
      return {
        id: file.id,
        path: file.path,
        functionCount: functionCounts.get(file.id) ?? 0,
        importCount: metrics?.fanOut ?? 0,
        dependentCount: metrics?.fanIn ?? 0,
        couplingScore: metrics?.score ?? 0
      };
    }),
    edges: dependencyEdges.map((edge) => ({
      from: edge.fromFile,
      to: edge.toFile,
      type: edge.type
    })),
    circularDependencies: detectCircularDependencies(
      importEdges.map((edge) => ({ from: edge.fromFile, to: edge.toFile }))
    ),
    overCoupledModules,
    couplingScores,
    unusedFiles,
    deadCodeCandidates
  };
};

export class DependencyGraphBuilder {
  public async buildForRepo(repoId: string): Promise<DependencyGraph> {
    const [dependencyEdges, codeFiles, astNodes] = await Promise.all([
      prisma.dependencyEdge.findMany({ where: { repoId } }),
      prisma.codeFile.findMany({
        where: { repoId },
        select: { id: true, path: true }
      }),
      prisma.aSTNode.findMany({
        where: {
          file: { repoId }
        },
        select: { fileId: true, type: true, name: true }
      })
    ]);

    return computeDependencyGraph({ codeFiles, astNodes, dependencyEdges });
  }
}
