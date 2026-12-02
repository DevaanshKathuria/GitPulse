"use client";

import { type ChangeEvent, use, useMemo, useState } from "react";
import { RepoTabs } from "../../../../components/repo-tabs";
import { Badge } from "../../../../components/ui/badge";
import { Button } from "../../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../../components/ui/card";
import { Input } from "../../../../components/ui/input";
import { Progress } from "../../../../components/ui/progress";
import { api, type SearchResult, type SearchStrategy } from "../../../../lib/api";

const languages = [
  "",
  "typescript",
  "javascript",
  "python",
  "go",
  "markdown",
  "json",
  "yaml",
  "sql",
  "shell"
];

const normalizeDisplayScore = (score: number, strategy: string, maxScore: number): number => {
  if (!Number.isFinite(score)) return 0;
  if (strategy === "vector") {
    return Math.min(100, Math.max(0, score * 100));
  }
  if (maxScore <= 0) return 0;
  return Math.min(100, Math.max(0, (Math.max(score, 0) / maxScore) * 100));
};

export default function SearchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [query, setQuery] = useState("");
  const [strategy, setStrategy] = useState<SearchStrategy>("hybrid");
  const [language, setLanguage] = useState("");
  const [filePattern, setFilePattern] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [expandedChunks, setExpandedChunks] = useState<Record<string, boolean>>({});
  const [meta, setMeta] = useState<{
    latencyMs: number;
    strategy: string;
    cached: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const maxScore = useMemo(
    () => results.reduce((max, item) => Math.max(max, item.score), 0),
    [results]
  );

  const submit = async () => {
    setLoading(true);
    setError(null);

    const filters =
      language.length > 0 || filePattern.trim().length > 0
        ? {
            ...(language.length > 0 ? { language } : {}),
            ...(filePattern.trim().length > 0 ? { filePattern: filePattern.trim() } : {})
          }
        : undefined;

    try {
      const response = await api.search({
        query,
        repoId: id,
        strategy,
        filters,
        topK: 10
      });
      setResults(response.results);
      setMeta(response);
      setExpandedChunks({});
    } catch {
      setError("Search failed. Confirm the repository is ready and the API is running.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <RepoTabs repoId={id} active="search" />
      <Card>
        <CardHeader>
          <CardTitle>Semantic Search</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 lg:grid-cols-[1fr_200px_160px_auto]">
            <Input
              value={query}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
              placeholder="Find code by intent, symbol, or behavior"
            />
            <Input
              value={filePattern}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                setFilePattern(event.target.value)
              }
              placeholder="File filter (e.g. routes/*)"
            />
            <select
              className="h-9 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm"
              value={language}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setLanguage(event.target.value)}
            >
              {languages.map((item) => (
                <option key={item} value={item}>
                  {item || "all languages"}
                </option>
              ))}
            </select>
            <Button disabled={query.length < 3 || loading} onClick={() => void submit()}>
              {loading ? "Searching" : "Search"}
            </Button>
          </div>
          <div className="flex gap-3 text-sm text-slate-300">
            {(["hybrid", "vector", "bm25"] as const).map((item) => (
              <label key={item} className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={strategy === item}
                  onChange={() => setStrategy(item)}
                />
                {item}
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      {error !== null ? <Badge tone="red">{error}</Badge> : null}

      {meta ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-400">
            {results.length} results in {meta.latencyMs}ms via {meta.strategy}
          </span>
          {meta.cached ? <Badge tone="green">Cached</Badge> : null}
        </div>
      ) : null}

      <div className="space-y-3">
        {results.map((result) => {
          const isExpanded = Boolean(expandedChunks[result.chunkId]);
          const isLong = result.content.length > 260;

          return (
            <Card key={result.chunkId}>
              <CardContent className="space-y-3 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-100">{result.filePath}</p>
                    {result.functionName ? (
                      <p className="text-sm text-slate-400">{result.functionName}</p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone="gray">score {result.score.toFixed(3)}</Badge>
                    <Badge tone="blue">{result.language}</Badge>
                  </div>
                </div>
                <Progress value={normalizeDisplayScore(result.score, result.strategy, maxScore)} />
                <pre className="overflow-x-auto rounded-md bg-black/40 p-3 text-xs text-slate-300">
                  {isExpanded || !isLong ? result.content : `${result.content.slice(0, 260)}...`}
                </pre>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>
                    Lines {result.startLine ?? "-"} to {result.endLine ?? "-"}
                  </span>
                  {isLong ? (
                    <button
                      type="button"
                      className="text-sky-400 hover:underline"
                      onClick={() =>
                        setExpandedChunks((prev) => ({
                          ...prev,
                          [result.chunkId]: !isExpanded
                        }))
                      }
                    >
                      {isExpanded ? "Collapse" : "Show full chunk"}
                    </button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
