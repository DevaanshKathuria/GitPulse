import { describe, expect, it } from "vitest";
import {
  computeDependencyGraph,
  detectCircularDependencies
} from "../../packages/parser/src/dependency-graph.js";
import { resolveImportTarget } from "../../packages/parser/src/parser-orchestrator.js";
import { parseGo } from "../../packages/parser/src/parsers/go-parser.js";
import { parsePython } from "../../packages/parser/src/parsers/python-parser.js";
import { parseTypeScript } from "../../packages/parser/src/parsers/typescript-parser.js";

describe("Parser & DependencyGraph", () => {
  it("detectCircularDependencies returns a closed dependency cycle", () => {
    const cycles = detectCircularDependencies([
      { from: "src/a.ts", to: "src/b.ts" },
      { from: "src/b.ts", to: "src/c.ts" },
      { from: "src/c.ts", to: "src/a.ts" },
      { from: "src/d.ts", to: "src/e.ts" }
    ]);

    expect(cycles).toEqual([["src/a.ts", "src/b.ts", "src/c.ts", "src/a.ts"]]);
  });

  it("detectCircularDependencies ignores acyclic paths", () => {
    const cycles = detectCircularDependencies([
      { from: "src/index.ts", to: "src/server.ts" },
      { from: "src/server.ts", to: "src/routes.ts" }
    ]);

    expect(cycles).toEqual([]);
  });

  it("resolves NodeNext ESM .js imports to .ts source files", () => {
    const known = new Set(["src/index.ts", "src/lib/cache.ts", "apps/web/src/lib/api.ts"]);

    expect(resolveImportTarget("src/index.ts", "./lib/cache.js", known)).toBe("src/lib/cache.ts");
    expect(resolveImportTarget("apps/web/src/app/page.tsx", "@/lib/api", known)).toBe(
      "apps/web/src/lib/api.ts"
    );
  });

  it("parses TypeScript, Python, and Go declarations and imports", () => {
    const ts = parseTypeScript(
      "src/a.ts",
      `import { helper } from "./b.js";\nexport function run() { return helper(); }\n`
    );
    expect(ts.functions[0]?.name).toBe("run");
    expect(ts.imports[0]?.specifiers).toEqual(["helper"]);
    expect(ts.callGraph).toEqual([{ caller: "run", callee: "helper" }]);

    const py = parsePython(`from .utils import load\n@dec\ndef handler():\n  pass\n`);
    expect(py.functions[0]?.name).toBe("handler");
    expect(py.functions[0]?.decorators).toEqual(["dec"]);
    expect(py.imports[0]?.isExternal).toBe(false);

    const go = parseGo(`package main\nimport "fmt"\ntype Server struct{}\nfunc Start() {}\n`);
    expect(go.functions[0]?.name).toBe("Start");
    expect(go.functions[0]?.isExported).toBe(true);
    expect(go.classes[0]?.name).toBe("Server");
    expect(go.imports[0]?.source).toBe("fmt");
  });

  it("computes over-coupled modules, coupling scores, and dead-code candidates", () => {
    const callers = Array.from({ length: 16 }, (_, index) => ({
      id: `f-${index}`,
      path: `src/feature-${index}.ts`
    }));
    const files = [
      { id: "core", path: "src/core.ts" },
      { id: "dead", path: "src/orphan.ts" },
      ...callers
    ];
    const edges = callers.map((file) => ({
      fromFile: file.path,
      toFile: "src/core.ts",
      type: "import"
    }));
    const astNodes = [{ fileId: "dead", type: "export", name: "unusedHelper" }];

    const graph = computeDependencyGraph({
      codeFiles: files,
      astNodes,
      dependencyEdges: edges
    });

    expect(graph.overCoupledModules).toHaveLength(1);
    expect(graph.overCoupledModules[0]?.path).toBe("src/core.ts");
    expect(graph.overCoupledModules[0]?.dependentCount).toBe(16);
    expect(graph.deadCodeCandidates).toEqual([
      { filePath: "src/orphan.ts", exportedSymbols: ["unusedHelper"] }
    ]);
  });
});
