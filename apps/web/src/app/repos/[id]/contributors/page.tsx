"use client";

import { use, useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { RepoTabs } from "../../../../components/repo-tabs";
import { Badge } from "../../../../components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "../../../../components/ui/card";
import { Skeleton } from "../../../../components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "../../../../components/ui/table";
import { type ActivityTrend, api, type BusFactor, type Contributor } from "../../../../lib/api";
import { riskLevelTone } from "../../../../lib/ui-helpers";

export default function ContributorsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [contributors, setContributors] = useState<Contributor[] | null>(null);
  const [busFactor, setBusFactor] = useState<BusFactor | null>(null);
  const [busFactorPending, setBusFactorPending] = useState(false);
  const [selectedLogin, setSelectedLogin] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityTrend[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .contributors(id)
      .then((response) => {
        if (active) {
          setContributors(response);
          const first = response[0];
          if (first !== undefined) {
            setSelectedLogin((prev) => prev ?? first.login);
          }
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(
            requestError instanceof Error ? requestError.message : "Unable to load contributors"
          );
        }
      });

    void api
      .busFactor(id)
      .then((response) => {
        if (!active) return;
        if ("overall" in response) {
          setBusFactor(response);
          setBusFactorPending(false);
        } else {
          setBusFactorPending(true);
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Unable to load bus-factor analysis"
          );
        }
      });

    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!busFactorPending) {
      return;
    }

    const timer = setInterval(() => {
      void api
        .busFactor(id)
        .then((response) => {
          if ("overall" in response) {
            setBusFactor(response);
            setBusFactorPending(false);
          }
        })
        .catch(() => undefined);
    }, 3000);

    return () => clearInterval(timer);
  }, [busFactorPending, id]);

  useEffect(() => {
    if (selectedLogin === null) {
      return;
    }

    let active = true;
    setActivityLoading(true);
    void api
      .contributorActivity(id, selectedLogin)
      .then((data) => {
        if (active) {
          setActivity(data);
        }
      })
      .catch(() => {
        if (active) setActivity([]);
      })
      .finally(() => {
        if (active) setActivityLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id, selectedLogin]);

  const directoryRows = useMemo(() => {
    if (busFactor === null) return [];
    return Object.entries(busFactor.byDirectory).map(([directory, value]) => ({
      directory,
      ...value,
      risk: busFactor.risks.find((item) => item.directory === directory)?.risk ?? "healthy"
    }));
  }, [busFactor]);

  if (error !== null) {
    return (
      <div className="space-y-6">
        <RepoTabs repoId={id} active="contributors" />
        <Card>
          <CardContent className="p-4 text-sm text-red-300">{error}</CardContent>
        </Card>
      </div>
    );
  }

  if (contributors === null) {
    return <Skeleton className="h-96" />;
  }

  const health =
    busFactor === null
      ? "pending"
      : busFactor.overall <= 1
        ? "critical"
        : busFactor.overall <= 2
          ? "low"
          : "healthy";

  return (
    <div className="space-y-6">
      <RepoTabs repoId={id} active="contributors" />
      <Card>
        <CardHeader>
          <CardTitle>Contributors (click a row for 12-week activity)</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH>Login</TH>
                <TH>Commits</TH>
                <TH>Lines Added</TH>
                <TH>Lines Removed</TH>
                <TH>Files Owned</TH>
              </TR>
            </THead>
            <TBody>
              {contributors.length === 0 ? (
                <TR>
                  <TD colSpan={5}>
                    Contributor analytics require a GitHub token and a fresh repository sync.
                  </TD>
                </TR>
              ) : null}
              {contributors.map((contributor) => (
                <TR
                  key={contributor.login}
                  className={`cursor-pointer hover:bg-slate-900 ${
                    selectedLogin === contributor.login ? "bg-slate-900/80" : ""
                  }`}
                  onClick={() => setSelectedLogin(contributor.login)}
                >
                  <TD className="font-medium text-sky-300">{contributor.login}</TD>
                  <TD>{contributor.commitCount}</TD>
                  <TD>{contributor.linesAdded}</TD>
                  <TD>{contributor.linesRemoved}</TD>
                  <TD>{contributor.ownedFilesCount}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>

      {selectedLogin !== null ? (
        <Card>
          <CardHeader>
            <CardTitle>12-Week Activity Trend — {selectedLogin}</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            {activityLoading ? (
              <Skeleton className="h-full" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activity}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="week" stroke="#94a3b8" fontSize={12} />
                  <YAxis stroke="#94a3b8" fontSize={12} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0f172a",
                      borderColor: "#334155",
                      color: "#e2e8f0"
                    }}
                  />
                  <Bar dataKey="commits" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Bus Factor</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-end gap-3">
            <p className="text-5xl font-semibold">{busFactor?.overall ?? "-"}</p>
            <Badge tone={riskLevelTone(health)}>{health}</Badge>
          </div>
          <Table>
            <THead>
              <TR>
                <TH>Directory</TH>
                <TH>Bus Factor</TH>
                <TH>Owners</TH>
                <TH>Risk</TH>
              </TR>
            </THead>
            <TBody>
              {directoryRows.map((row) => (
                <TR key={row.directory}>
                  <TD>{row.directory}</TD>
                  <TD>{row.busFactor}</TD>
                  <TD>{row.owners.join(", ")}</TD>
                  <TD>
                    <Badge tone={riskLevelTone(row.risk)}>{row.risk}</Badge>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
