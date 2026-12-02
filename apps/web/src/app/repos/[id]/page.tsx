"use client";

import { use, useCallback, useEffect, useState } from "react";
import { RepoTabs } from "../../../components/repo-tabs";
import { StatusBadge } from "../../../components/status-badge";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { Skeleton } from "../../../components/ui/skeleton";
import { api, type Contributor, type Repository } from "../../../lib/api";
import { formatDate } from "../../../lib/ui-helpers";

export default function RepoDashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [repo, setRepo] = useState<Repository | null>(null);
  const [contributors, setContributors] = useState<Contributor[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [repoData, contributorData] = await Promise.all([
        api.getRepo(id),
        api.contributors(id).catch(() => [])
      ]);
      setRepo(repoData);
      setContributors(contributorData);
      setError(null);
    } catch (caughtError: unknown) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to load repository.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (repo === null || (repo.status !== "pending" && repo.status !== "indexing")) {
      return;
    }

    const timer = setInterval(() => {
      void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [load, repo]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      await api.syncRepo(id);
      await load();
    } catch (caughtError: unknown) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to queue sync.");
    } finally {
      setSyncing(false);
    }
  };

  if (error !== null && repo === null) {
    return (
      <Card>
        <CardContent className="p-4 text-sm text-red-300">{error}</CardContent>
      </Card>
    );
  }

  if (repo === null) {
    return <Skeleton className="h-80" />;
  }

  const stats = [
    ["Commits", repo.commitCount ?? 0],
    ["Pull Requests", repo.prCount ?? 0],
    ["Files", repo.fileCount ?? 0],
    ["Contributors", contributors.length]
  ] as const;

  const isBusy = syncing || repo.status === "pending" || repo.status === "indexing";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            {repo.owner}/{repo.name}
          </h1>
          <p className="mt-1 break-all text-sm text-slate-400">{repo.githubUrl}</p>
        </div>
        <div className="flex items-center gap-3">
          <StatusBadge status={repo.status} />
          <Button variant="secondary" disabled={isBusy} onClick={() => void handleSync()}>
            {syncing ? "Queueing..." : "Sync Now"}
          </Button>
        </div>
      </div>

      {error !== null ? <Badge tone="red">{error}</Badge> : null}

      <div className="grid gap-4 md:grid-cols-4">
        {stats.map(([label, value]) => (
          <Card key={label}>
            <CardHeader>
              <CardTitle className="text-sm text-slate-400">{label}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-semibold">{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Ingestion</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm text-slate-300 md:grid-cols-3">
          <p>
            Status: <span className="text-slate-100">{repo.status}</span>
          </p>
          <p>Last synced: {formatDate(repo.lastSyncedAt)}</p>
          <p>Job: {repo.latestIngestionJob?.status ?? "none"}</p>
        </CardContent>
      </Card>

      <RepoTabs repoId={id} active="" />
    </div>
  );
}
