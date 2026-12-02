import { type ASTNode, type Prisma, type PullRequest, prisma } from "@gitpulse/db";
import { toJsonSafe } from "@gitpulse/shared";
import OpenAI from "openai";

export interface ChangedDependencies {
  added: string[];
  removed: string[];
}

export interface ComplexityEstimate {
  linesAdded: number;
  linesRemoved: number;
  filesChanged: number;
  score: number;
}

export type ASTNodeWithFilePath = ASTNode & {
  file?: { path: string };
};

const geminiOpenAiBaseUrl = "https://generativelanguage.googleapis.com/v1beta/openai/";

const riskFileKeywords = ["auth", "security", "middleware", "database", "migration", "schema"];

const importSourcePattern = /(?:import\s+(?:[^'"]+\s+from\s+)?|require\s*\()\s*['"]([^'"]+)['"]/;
const removedExportPattern =
  /^-\s*export\s+(?:async\s+)?(function|class|interface|const|let|var|type|enum)\s+([A-Za-z_$][\w$]*)/;
const removedNamedExportPattern = /^-\s*export\s*\{([^}]+)\}/;
const addedExportPattern =
  /^\+\s*export\s+(?:async\s+)?(function|class|interface|const|let|var|type|enum)\s+([A-Za-z_$][\w$]*)/;

const dedupe = (values: string[]): string[] => [...new Set(values)];

export const extractChangedFiles = (diff: string): string[] => {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("diff --git "))
    .map((line) => {
      const parts = line.split(" ");
      const filePath = parts[3]?.replace(/^b\//, "");
      return filePath ?? null;
    })
    .filter((filePath): filePath is string => filePath !== null);
};

interface LlmConfig {
  apiKey: string;
  baseURL: string | undefined;
  model: string;
}

const resolveLlmConfig = (overrideApiKey?: string): LlmConfig => {
  const apiKey =
    overrideApiKey ??
    process.env.LLM_API_KEY?.trim() ??
    process.env.GEMINI_API_KEY?.trim() ??
    process.env.OPENAI_API_KEY?.trim() ??
    "";

  const explicitBaseUrl = process.env.LLM_BASE_URL?.trim();
  const ollamaBaseUrl = process.env.OLLAMA_BASE_URL?.trim();
  const hasGeminiKey =
    (process.env.GEMINI_API_KEY?.trim().length ?? 0) > 0 &&
    (process.env.OPENAI_API_KEY?.trim().length ?? 0) === 0 &&
    (process.env.LLM_API_KEY?.trim().length ?? 0) === 0;

  let baseURL = explicitBaseUrl;
  let model = process.env.LLM_MODEL?.trim();
  let resolvedKey = apiKey;

  if (baseURL === undefined || baseURL.length === 0) {
    if (
      hasGeminiKey ||
      ((process.env.GEMINI_API_KEY?.trim().length ?? 0) > 0 &&
        resolvedKey === process.env.GEMINI_API_KEY?.trim())
    ) {
      baseURL = geminiOpenAiBaseUrl;
      model ??= "gemini-2.5-flash";
    } else if (
      resolvedKey.length === 0 &&
      ollamaBaseUrl !== undefined &&
      ollamaBaseUrl.length > 0
    ) {
      baseURL = ollamaBaseUrl.endsWith("/v1")
        ? ollamaBaseUrl
        : `${ollamaBaseUrl.replace(/\/$/, "")}/v1`;
      resolvedKey = "ollama";
      model ??= "qwen2.5-coder:7b";
    }
  } else if (resolvedKey.length === 0 && baseURL.includes("11434")) {
    resolvedKey = "ollama";
    model ??= "qwen2.5-coder:7b";
  }

  return {
    apiKey: resolvedKey,
    baseURL: baseURL && baseURL.length > 0 ? baseURL : undefined,
    model: model && model.length > 0 ? model : "gpt-4o"
  };
};

const fallbackSummary = (
  pr: PullRequest,
  complexity: ComplexityEstimate,
  breakingChanges: string[]
): string => {
  const parts = [
    `Pull request #${pr.number} ("${pr.title}") touches ${complexity.filesChanged} file(s) with +${complexity.linesAdded}/-${complexity.linesRemoved} lines.`,
    breakingChanges.length > 0
      ? `Detected ${breakingChanges.length} potential breaking export change(s): ${breakingChanges.slice(0, 3).join("; ")}.`
      : "No removed or renamed exported symbols were detected in the diff.",
    "Generated locally via deterministic diff analysis (no external LLM configured)."
  ];
  return parts.join(" ");
};

export class PRIntelligenceService {
  private readonly model: string;
  private readonly client: OpenAI | null;

  public constructor(apiKey?: string) {
    const resolved = resolveLlmConfig(apiKey);
    this.model = resolved.model;
    this.client =
      resolved.apiKey.length > 0
        ? new OpenAI({ apiKey: resolved.apiKey, baseURL: resolved.baseURL })
        : null;
  }

  public async summarizePR(
    pr: PullRequest,
    complexity = this.estimateComplexity(pr.diff ?? ""),
    breakingChanges: string[] = []
  ): Promise<string> {
    if (this.client === null) {
      return fallbackSummary(pr, complexity, breakingChanges);
    }

    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages: [
          {
            role: "system",
            content:
              "You are a senior software engineer reviewing a pull request. Provide a concise technical summary in 3-5 sentences. Focus on: what changed, why it matters, and any risks."
          },
          {
            role: "user",
            content: `PR Title: ${pr.title}\n\nDescription: ${
              pr.body ?? ""
            }\n\nDiff (truncated to 3000 chars):\n${pr.diff?.slice(0, 3000) ?? ""}`
          }
        ]
      });

      return (
        completion.choices[0]?.message.content ?? fallbackSummary(pr, complexity, breakingChanges)
      );
    } catch {
      return fallbackSummary(pr, complexity, breakingChanges);
    }
  }

  public async detectChangedDeps(diff: string): Promise<ChangedDependencies> {
    const added: string[] = [];
    const removed: string[] = [];

    for (const line of diff.split("\n")) {
      if (
        (!line.startsWith("+") && !line.startsWith("-")) ||
        line.startsWith("+++") ||
        line.startsWith("---") ||
        (!line.includes("import") && !line.includes("require"))
      ) {
        continue;
      }

      const source = importSourcePattern.exec(line)?.[1];
      if (source === undefined) {
        continue;
      }

      if (line.startsWith("+")) {
        added.push(source);
      } else {
        removed.push(source);
      }
    }

    return {
      added: dedupe(added),
      removed: dedupe(removed)
    };
  }

  public estimateComplexity(diff: string): ComplexityEstimate {
    const lines = diff.split("\n");
    const linesAdded = lines.filter(
      (line) => line.startsWith("+") && !line.startsWith("+++")
    ).length;
    const linesRemoved = lines.filter(
      (line) => line.startsWith("-") && !line.startsWith("---")
    ).length;
    const filesChanged = lines.filter((line) => line.startsWith("diff --git")).length;

    return {
      linesAdded,
      linesRemoved,
      filesChanged,
      score: Math.min((linesAdded + linesRemoved) * 0.4 + filesChanged * 10, 100)
    };
  }

  public async scoreRisk(
    pr: PullRequest,
    changedFiles: string[],
    complexity: ComplexityEstimate,
    precomputedChangedDeps?: ChangedDependencies
  ): Promise<number> {
    const changedDeps = precomputedChangedDeps ?? (await this.detectChangedDeps(pr.diff ?? ""));
    let score = 0;

    if (complexity.score > 50) {
      score += 20;
    }
    if (complexity.filesChanged > 10) {
      score += 15;
    }
    if (
      changedFiles.some((file) =>
        riskFileKeywords.some((keyword) => file.toLowerCase().includes(keyword))
      )
    ) {
      score += 25;
    }
    if (changedDeps.added.length > 3) {
      score += 10;
    }
    if (!changedFiles.some((file) => file.includes(".test.") || file.includes(".spec."))) {
      score += 15;
    }
    if (changedFiles.length > 20) {
      score += 15;
    }

    return Math.min(score, 100);
  }

  public detectBreakingChanges(diff: string, astNodes: ASTNodeWithFilePath[]): string[] {
    const breakingChanges: string[] = [];
    const astSymbolTypes = new Map<string, string>();

    for (const node of astNodes) {
      if (
        node.name !== null &&
        (node.type === "function" || node.type === "class" || node.type === "interface")
      ) {
        const key = node.file?.path ? `${node.file.path}:${node.name}` : node.name;
        astSymbolTypes.set(key, node.type);
        if (!astSymbolTypes.has(node.name)) {
          astSymbolTypes.set(node.name, node.type);
        }
      }
    }

    let currentFile = "";
    const removedByFile = new Map<string, Array<{ type: string; name: string }>>();
    const addedByFile = new Map<string, Array<{ type: string; name: string }>>();

    for (const line of diff.split("\n")) {
      if (line.startsWith("diff --git ")) {
        const parts = line.split(" ");
        currentFile = parts[3]?.replace(/^b\//, "") ?? "";
        continue;
      }

      const removedExport = removedExportPattern.exec(line);
      if (removedExport?.[1] !== undefined && removedExport[2] !== undefined) {
        const kind =
          astSymbolTypes.get(`${currentFile}:${removedExport[2]}`) ??
          astSymbolTypes.get(removedExport[2]) ??
          removedExport[1];
        const name = removedExport[2];
        breakingChanges.push(`Removed exported ${kind}: ${name}`);
        removedByFile.set(currentFile, [
          ...(removedByFile.get(currentFile) ?? []),
          { type: kind, name }
        ]);
      }

      const removedNamedExports = removedNamedExportPattern.exec(line)?.[1];
      if (removedNamedExports !== undefined) {
        for (const exportName of removedNamedExports.split(",")) {
          const name = exportName.trim().split(/\s+as\s+/)[0];
          if (name !== undefined && name.length > 0) {
            const kind =
              astSymbolTypes.get(`${currentFile}:${name}`) ?? astSymbolTypes.get(name) ?? "symbol";
            breakingChanges.push(`Removed exported ${kind}: ${name}`);
          }
        }
      }

      const addedExport = addedExportPattern.exec(line);
      if (addedExport?.[1] !== undefined && addedExport[2] !== undefined) {
        const kind =
          astSymbolTypes.get(`${currentFile}:${addedExport[2]}`) ??
          astSymbolTypes.get(addedExport[2]) ??
          addedExport[1];
        addedByFile.set(currentFile, [
          ...(addedByFile.get(currentFile) ?? []),
          { type: kind, name: addedExport[2] }
        ]);
      }
    }

    for (const [filePath, removed] of removedByFile.entries()) {
      const added = addedByFile.get(filePath) ?? [];
      for (const removedItem of removed) {
        const candidate = added.find(
          (item) => item.type === removedItem.type && item.name !== removedItem.name
        );
        if (candidate !== undefined) {
          breakingChanges.push(
            `Renamed ${removedItem.type}: ${removedItem.name} -> ${candidate.name}`
          );
        }
      }
    }

    return dedupe(breakingChanges);
  }

  public async analyzePR(prId: string): Promise<void> {
    const pr = await prisma.pullRequest.findUnique({
      where: { id: prId }
    });

    if (pr === null) {
      return;
    }

    const diff = pr.diff ?? "";
    const changedFiles = extractChangedFiles(diff);
    const astNodes =
      changedFiles.length > 0
        ? await prisma.aSTNode.findMany({
            where: {
              file: {
                repoId: pr.repoId,
                path: { in: changedFiles }
              }
            },
            include: {
              file: {
                select: { path: true }
              }
            }
          })
        : [];
    const complexity = this.estimateComplexity(diff);
    const changedDeps = await this.detectChangedDeps(diff);
    const breakingChanges = this.detectBreakingChanges(diff, astNodes);
    const [summary, risk] = await Promise.all([
      this.summarizePR(pr, complexity, breakingChanges),
      this.scoreRisk(pr, changedFiles, complexity, changedDeps)
    ]);

    await prisma.pullRequest.update({
      where: { id: pr.id },
      data: {
        summary,
        riskScore: risk,
        metadata: toJsonSafe<Prisma.InputJsonValue>({
          complexity,
          changedDeps,
          breakingChanges,
          changedFiles,
          analyzedAt: new Date().toISOString()
        })
      }
    });
  }
}
