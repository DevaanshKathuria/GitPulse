"use client";

import dagre from "@dagrejs/dagre";
import { Background, Controls, type Edge, type Node, ReactFlow } from "@xyflow/react";
import { use, useEffect, useMemo, useState } from "react";
import { RepoTabs } from "../../../../components/repo-tabs";
import { Badge } from "../../../../components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "../../../../components/ui/card";
import { Skeleton } from "../../../../components/ui/skeleton";
import { type ArchitectureGraph, api } from "../../../../lib/api";

const filename = (filePath: string): string => filePath.split("/").pop() ?? filePath;

const NODE_WIDTH = 180;
const NODE_HEIGHT = 44;

const layoutWithDagre = (nodes: Node[], edges: Edge[]): Node[] => {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: "LR", nodesep: 36, ranksep: 72 });

  for (const node of nodes) {
    graph.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  for (const edge of edges) {
    if (graph.hasNode(edge.source) && graph.hasNode(edge.target)) {
      graph.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(graph);

  return nodes.map((node) => {
    const pos = graph.node(node.id) as { x: number; y: number } | undefined;
    return {
      ...node,
      position: {
        x: (pos?.x ?? 0) - NODE_WIDTH / 2,
        y: (pos?.y ?? 0) - NODE_HEIGHT / 2
      }
    };
  });
};

export default function ArchitecturePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [graph, setGraph] = useState<ArchitectureGraph | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .architecture(id)
      .then((data) => {
        if (active) setGraph(data);
      })
      .catch((caughtError: unknown) => {
        if (active) {
          setError(
            caughtError instanceof Error ? caughtError.message : "Unable to load architecture graph"
          );
        }
      });

    return () => {
      active = false;
    };
  }, [id]);

  const circularFiles = useMemo(() => new Set(graph?.circularDependencies.flat() ?? []), [graph]);
  const unusedFiles = useMemo(() => new Set(graph?.unusedFiles ?? []), [graph]);
  const overCoupledFiles = useMemo(
    () => new Set(graph?.overCoupledModules.map((item) => item.path) ?? []),
    [graph]
  );

  const flow = useMemo((): { nodes: Node[]; edges: Edge[] } => {
    if (graph === null) {
      return { nodes: [], edges: [] };
    }

    const rawNodes: Node[] = graph.nodes.map((node) => {
      const isCircular = circularFiles.has(node.path);
      const isOverCoupled = overCoupledFiles.has(node.path);
      const isUnused = unusedFiles.has(node.path);

      return {
        id: node.path,
        position: { x: 0, y: 0 },
        data: { label: `${filename(node.path)} (${node.dependentCount}↑)` },
        style: {
          border: `1px solid ${
            isCircular ? "#ef4444" : isOverCoupled ? "#f59e0b" : isUnused ? "#64748b" : "#38bdf8"
          }`,
          background: isCircular
            ? "#3f1218"
            : isOverCoupled
              ? "#3a2508"
              : isUnused
                ? "#111827"
                : "#0f172a",
          color: "#e5e7eb",
          fontSize: 12,
          width: NODE_WIDTH
        }
      };
    });

    const edges: Edge[] = graph.edges.map((edge, index) => ({
      id: `${edge.from}-${edge.to}-${edge.type}-${index}`,
      source: edge.from,
      target: edge.to,
      label: edge.type,
      animated: circularFiles.has(edge.from) && circularFiles.has(edge.to),
      style: edge.type === "call" ? { strokeDasharray: "4 2", stroke: "#a855f7" } : undefined
    }));

    return {
      nodes: layoutWithDagre(rawNodes, edges),
      edges
    };
  }, [circularFiles, graph, overCoupledFiles, unusedFiles]);

  if (error !== null) {
    return (
      <div className="space-y-6">
        <RepoTabs repoId={id} active="architecture" />
        <Card>
          <CardContent className="p-4 text-sm text-red-300">{error}</CardContent>
        </Card>
      </div>
    );
  }

  if (graph === null) {
    return <Skeleton className="h-[620px]" />;
  }

  const topCoupled = graph.couplingScores.slice(0, 6);

  return (
    <div className="space-y-6">
      <RepoTabs repoId={id} active="architecture" />
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card className="h-[650px] overflow-hidden">
          <ReactFlow nodes={flow.nodes} edges={flow.edges} fitView>
            <Background />
            <Controls />
          </ReactFlow>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Stats</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-sm">
              <p>
                Total files
                <br />
                <span className="text-xl text-slate-100">{graph.stats.totalFiles}</span>
              </p>
              <p>
                Total edges
                <br />
                <span className="text-xl text-slate-100">{graph.stats.totalEdges}</span>
              </p>
              <p>
                Circular
                <br />
                <span className="text-xl text-red-300">{graph.stats.circularCount}</span>
              </p>
              <p>
                Over-coupled
                <br />
                <span className="text-xl text-amber-300">{graph.stats.overCoupledCount}</span>
              </p>
              <p>
                Unused
                <br />
                <span className="text-xl text-slate-300">{graph.stats.unusedCount}</span>
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Over-coupled &amp; Coupling Scores</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {graph.overCoupledModules.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-amber-300">Modules with &gt;15 dependents</p>
                  {graph.overCoupledModules.map((mod) => (
                    <p key={mod.path} className="truncate text-amber-200">
                      {mod.path} ({mod.dependentCount} dependents)
                    </p>
                  ))}
                </div>
              ) : (
                <Badge tone="green">No over-coupled modules (&gt;15 dependents)</Badge>
              )}
              {topCoupled.length > 0 ? (
                <div className="mt-2 space-y-1 border-t border-slate-800 pt-2">
                  {topCoupled.map((item) => (
                    <div key={item.path} className="flex justify-between gap-2 text-slate-400">
                      <span className="truncate">{item.path}</span>
                      <span className="shrink-0 text-slate-200">
                        in:{item.fanIn} out:{item.fanOut} ({item.score})
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Circular Dependencies</CardTitle>
            </CardHeader>
            <CardContent>
              <details open>
                <summary className="cursor-pointer text-sm text-slate-300">Show cycles</summary>
                <div className="mt-3 space-y-2">
                  {graph.circularDependencies.length === 0 ? (
                    <Badge>None</Badge>
                  ) : (
                    graph.circularDependencies.map((cycle) => (
                      <p key={cycle.join("->")} className="text-xs text-red-200">
                        {cycle.join(" -> ")}
                      </p>
                    ))
                  )}
                </div>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Dead Code Candidates</CardTitle>
            </CardHeader>
            <CardContent>
              <details>
                <summary className="cursor-pointer text-sm text-slate-300">
                  Show candidates ({graph.deadCodeCandidates.length})
                </summary>
                <div className="mt-3 max-h-56 space-y-2 overflow-auto">
                  {graph.deadCodeCandidates.length === 0 ? (
                    <Badge>None</Badge>
                  ) : (
                    graph.deadCodeCandidates.map((candidate) => (
                      <div key={candidate.filePath} className="text-xs text-slate-400">
                        <p className="text-slate-200">{candidate.filePath}</p>
                        <p className="text-slate-500">
                          exports: {candidate.exportedSymbols.join(", ")}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </details>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
