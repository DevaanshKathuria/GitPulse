import path from "node:path";
import { prisma } from "@gitpulse/db";
import { createLogger } from "@gitpulse/shared";
import { parseGo } from "./parsers/go-parser.js";
import { parsePython } from "./parsers/python-parser.js";
import { parseTypeScript } from "./parsers/typescript-parser.js";
import type { ParsedImport, ParsedRoute, ParseResult } from "./types.js";

const logger = createLogger("gitpulse-parser");

const jsToTsExtensions = new Map<string, string[]>([
  [".js", [".ts", ".tsx", ".js", ".jsx"]],
  [".jsx", [".tsx", ".ts", ".jsx", ".js"]],
  [".mjs", [".mts", ".ts", ".mjs", ".js"]],
  [".cjs", [".cts", ".ts", ".cjs", ".js"]]
]);

const parseByLanguage = (
  filePath: string,
  content: string,
  language: string
): ParseResult | null => {
  switch (language) {
    case "typescript":
    case "javascript":
      return parseTypeScript(filePath, content);
    case "python":
      return parsePython(content);
    case "go":
      return parseGo(content);
    default:
      return null;
  }
};

export const resolveKnownPath = (basePath: string, knownFilePaths: Set<string>): string => {
  const normalized = path.posix.normalize(basePath).replace(/^\//, "");
  const ext = path.posix.extname(normalized);
  const stem = ext.length > 0 ? normalized.slice(0, -ext.length) : normalized;
  const mappedExts = jsToTsExtensions.get(ext) ?? [];

  const candidates = [
    normalized,
    ...mappedExts.map((candidateExt) => `${stem}${candidateExt}`),
    `${normalized}.ts`,
    `${normalized}.tsx`,
    `${normalized}.js`,
    `${normalized}.jsx`,
    `${normalized}.py`,
    `${normalized}.go`,
    path.posix.join(normalized, "index.ts"),
    path.posix.join(normalized, "index.tsx"),
    path.posix.join(normalized, "index.js"),
    path.posix.join(normalized, "index.jsx"),
    path.posix.join(normalized, "__init__.py")
  ];

  return candidates.find((candidate) => knownFilePaths.has(candidate)) ?? normalized;
};

export const resolveImportTarget = (
  filePath: string,
  source: string,
  knownFilePaths: Set<string>
): string | null => {
  if (source.startsWith("@/")) {
    const aliasPath = source.slice(2);
    const prefixes = ["src/", "apps/web/src/", "apps/api/src/", ""];
    for (const prefix of prefixes) {
      const resolved = resolveKnownPath(`${prefix}${aliasPath}`, knownFilePaths);
      if (knownFilePaths.has(resolved)) {
        return resolved;
      }
    }
    return null;
  }

  if (source.startsWith("/")) {
    return resolveKnownPath(source.slice(1), knownFilePaths);
  }

  if (source.startsWith(".")) {
    if (filePath.endsWith(".py") && /^\.+[^./]/.test(source)) {
      const dots = source.match(/^\.+/)?.[0].length ?? 1;
      const mod = source.slice(dots).replace(/\./g, "/");
      let baseDir = path.posix.dirname(filePath);
      for (let up = 1; up < dots; up += 1) {
        baseDir = path.posix.dirname(baseDir);
      }
      return resolveKnownPath(path.posix.join(baseDir, mod), knownFilePaths);
    }

    return resolveKnownPath(path.posix.join(path.posix.dirname(filePath), source), knownFilePaths);
  }

  return null;
};

const buildSymbolToFileMap = (
  filePath: string,
  imports: ParsedImport[],
  knownFilePaths: Set<string>
): { symbolTargets: Map<string, string>; namespaceTargets: Map<string, string> } => {
  const symbolTargets = new Map<string, string>();
  const namespaceTargets = new Map<string, string>();

  for (const parsedImport of imports) {
    if (parsedImport.isExternal) {
      continue;
    }

    const target = resolveImportTarget(filePath, parsedImport.source, knownFilePaths);
    if (target === null || !knownFilePaths.has(target)) {
      continue;
    }

    for (const specifier of parsedImport.specifiers) {
      symbolTargets.set(specifier, target);
    }

    if (parsedImport.defaultSpecifier !== undefined) {
      symbolTargets.set(parsedImport.defaultSpecifier, target);
    }

    if (parsedImport.namespaceSpecifier !== undefined) {
      namespaceTargets.set(parsedImport.namespaceSpecifier, target);
    }
  }

  return { symbolTargets, namespaceTargets };
};

const routeMetadata = (route: ParsedRoute): Record<string, string | number> => ({
  method: route.method,
  path: route.path,
  line: route.line
});

export class ParserOrchestrator {
  public async parse(
    fileId: string,
    filePath: string,
    content: string,
    language: string
  ): Promise<void> {
    const result = parseByLanguage(filePath, content, language);

    if (result === null) {
      return;
    }

    const codeFile = await prisma.codeFile.findUnique({
      where: { id: fileId },
      select: { repoId: true, repo: { select: { codeFiles: { select: { path: true } } } } }
    });

    if (codeFile === null) {
      return;
    }

    const knownFilePaths = new Set(
      codeFile.repo.codeFiles.map((file) => path.posix.normalize(file.path))
    );

    const astRows = [
      ...result.functions.map((fn) => ({
        fileId,
        type: "function",
        name: fn.name,
        startLine: fn.startLine,
        endLine: fn.endLine,
        metadata: {
          params: fn.params,
          returnType: fn.returnType ?? null,
          isExported: fn.isExported,
          decorators: fn.decorators ?? []
        }
      })),
      ...result.classes.map((cls) => ({
        fileId,
        type: "class",
        name: cls.name,
        startLine: cls.startLine,
        endLine: cls.endLine,
        metadata: {
          isExported: cls.isExported
        }
      })),
      ...result.interfaces.map((iface) => ({
        fileId,
        type: "interface",
        name: iface.name,
        startLine: iface.startLine,
        endLine: iface.endLine,
        metadata: { isExported: true }
      })),
      ...result.routes.map((route) => ({
        fileId,
        type: "route",
        name: `${route.method.toUpperCase()} ${route.path}`,
        startLine: route.line,
        endLine: route.line,
        metadata: routeMetadata(route)
      })),
      ...result.exports.map((exp) => ({
        fileId,
        type: "export",
        name: exp.name,
        startLine: null,
        endLine: null,
        metadata: { exportType: exp.type }
      }))
    ];

    const edgeRows: Array<{ repoId: string; fromFile: string; toFile: string; type: string }> = [];
    const seenEdges = new Set<string>();

    const addEdge = (toFile: string, type: "import" | "call"): void => {
      const key = `${type}:${toFile}`;
      if (seenEdges.has(key) || toFile === filePath) {
        return;
      }
      seenEdges.add(key);
      edgeRows.push({
        repoId: codeFile.repoId,
        fromFile: filePath,
        toFile,
        type
      });
    };

    for (const parsedImport of result.imports) {
      if (parsedImport.isExternal) {
        continue;
      }

      const toFile = resolveImportTarget(filePath, parsedImport.source, knownFilePaths);
      if (toFile !== null) {
        addEdge(toFile, "import");
      }
    }

    const { symbolTargets, namespaceTargets } = buildSymbolToFileMap(
      filePath,
      result.imports,
      knownFilePaths
    );

    for (const call of result.callGraph) {
      const targetFile =
        (call.qualifier !== undefined ? namespaceTargets.get(call.qualifier) : undefined) ??
        symbolTargets.get(call.callee);

      if (targetFile !== undefined) {
        addEdge(targetFile, "call");
      }
    }

    await prisma.$transaction([
      prisma.aSTNode.deleteMany({ where: { fileId } }),
      prisma.dependencyEdge.deleteMany({
        where: {
          repoId: codeFile.repoId,
          fromFile: filePath
        }
      }),
      ...(astRows.length > 0 ? [prisma.aSTNode.createMany({ data: astRows })] : []),
      ...(edgeRows.length > 0
        ? [prisma.dependencyEdge.createMany({ data: edgeRows, skipDuplicates: true })]
        : [])
    ]);

    logger.info(
      {
        fileId,
        filePath,
        functionCount: result.functions.length,
        importCount: result.imports.length,
        edgeCount: edgeRows.length
      },
      `Parsed ${filePath}: ${result.functions.length} functions, ${result.imports.length} imports`
    );
  }
}
