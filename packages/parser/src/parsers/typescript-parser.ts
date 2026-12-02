import {
  type CallExpression,
  type FunctionDeclaration,
  type MethodDeclaration,
  Node,
  Project,
  SyntaxKind,
  type Node as TsMorphNode
} from "ts-morph";
import {
  emptyParseResult,
  type ParsedCall,
  type ParsedExport,
  type ParseResult
} from "../types.js";

const routeMethods = new Set(["get", "post", "put", "patch", "delete", "use"]);

const sharedProject = new Project({
  useInMemoryFileSystem: true,
  compilerOptions: {
    allowJs: true
  }
});

const isExternalImport = (source: string): boolean => {
  return !source.startsWith(".") && !source.startsWith("/") && !source.startsWith("@/");
};

const functionName = (node: FunctionDeclaration | MethodDeclaration): string | null => {
  return node.getName() ?? null;
};

const callDescriptor = (
  callExpression: CallExpression
): { callee: string; qualifier?: string } | null => {
  const expression = callExpression.getExpression();

  if (Node.isIdentifier(expression)) {
    return { callee: expression.getText() };
  }

  if (Node.isPropertyAccessExpression(expression)) {
    const receiver = expression.getExpression();
    return {
      callee: expression.getName(),
      qualifier: Node.isIdentifier(receiver) ? receiver.getText() : undefined
    };
  }

  return null;
};

const exportedType = (node: TsMorphNode): ParsedExport["type"] | null => {
  if (Node.isFunctionDeclaration(node)) return "function";
  if (Node.isClassDeclaration(node)) return "class";
  if (Node.isVariableStatement(node)) return "variable";
  return null;
};

const isRouteCall = (callExpression: CallExpression): boolean => {
  const expression = callExpression.getExpression();
  if (!Node.isPropertyAccessExpression(expression)) {
    return false;
  }

  const receiver = expression.getExpression().getText();
  return (
    (receiver === "router" || receiver === "app" || receiver === "fastify") &&
    routeMethods.has(expression.getName())
  );
};

export const parseTypeScript = (filePath: string, content: string): ParseResult => {
  const virtualPath = filePath.startsWith("/") ? filePath : `/${filePath}`;
  let sourceFile: ReturnType<Project["createSourceFile"]> | null = null;

  try {
    sourceFile = sharedProject.createSourceFile(virtualPath, content, {
      overwrite: true
    });
    const result = emptyParseResult();

    for (const importDeclaration of sourceFile.getImportDeclarations()) {
      const source = importDeclaration.getModuleSpecifierValue();
      const specifiers = importDeclaration
        .getNamedImports()
        .map((specifier) => specifier.getAliasNode()?.getText() ?? specifier.getName());
      const defaultSpecifier = importDeclaration.getDefaultImport()?.getText();
      const namespaceSpecifier = importDeclaration.getNamespaceImport()?.getText();

      result.imports.push({
        source,
        specifiers,
        defaultSpecifier,
        namespaceSpecifier,
        isExternal: isExternalImport(source)
      });
    }

    for (const fn of sourceFile.getFunctions()) {
      const name = fn.getName();
      if (name === undefined) {
        continue;
      }

      result.functions.push({
        name,
        startLine: fn.getStartLineNumber(),
        endLine: fn.getEndLineNumber(),
        params: fn.getParameters().map((parameter) => parameter.getName()),
        returnType: fn.getReturnTypeNode()?.getText(),
        isExported: fn.isExported()
      });
    }

    for (const cls of sourceFile.getClasses()) {
      const name = cls.getName();
      if (name === undefined) {
        continue;
      }

      result.classes.push({
        name,
        startLine: cls.getStartLineNumber(),
        endLine: cls.getEndLineNumber(),
        isExported: cls.isExported()
      });
    }

    for (const iface of sourceFile.getInterfaces()) {
      result.interfaces.push({
        name: iface.getName(),
        startLine: iface.getStartLineNumber(),
        endLine: iface.getEndLineNumber()
      });
    }

    for (const exportDeclaration of sourceFile.getExportDeclarations()) {
      for (const namedExport of exportDeclaration.getNamedExports()) {
        result.exports.push({
          name: namedExport.getName(),
          type: "variable"
        });
      }

      const reexportSource = exportDeclaration.getModuleSpecifierValue();
      if (reexportSource !== undefined) {
        result.imports.push({
          source: reexportSource,
          specifiers: exportDeclaration.getNamedExports().map((named) => named.getName()),
          isExternal: isExternalImport(reexportSource)
        });
      }
    }

    for (const statement of sourceFile.getStatements()) {
      if (Node.isExportAssignment(statement)) {
        result.exports.push({
          name: statement.getExpression().getText(),
          type: "default"
        });
        continue;
      }

      if (!Node.isExportable(statement) || !statement.isExported()) {
        continue;
      }

      const type = exportedType(statement);
      if (type === null) {
        continue;
      }

      if (Node.isVariableStatement(statement)) {
        for (const declaration of statement.getDeclarations()) {
          result.exports.push({ name: declaration.getName(), type });
        }
        continue;
      }

      if (Node.isFunctionDeclaration(statement) || Node.isClassDeclaration(statement)) {
        const name = statement.getName();
        if (name !== undefined) {
          result.exports.push({ name, type });
        }
      }
    }

    for (const callExpression of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (!isRouteCall(callExpression)) {
        continue;
      }

      const expression = callExpression.getExpression();
      const firstArg = callExpression.getArguments()[0];

      if (
        Node.isPropertyAccessExpression(expression) &&
        firstArg !== undefined &&
        Node.isStringLiteral(firstArg)
      ) {
        result.routes.push({
          method: expression.getName(),
          path: firstArg.getLiteralValue(),
          line: callExpression.getStartLineNumber()
        });
      }
    }

    const callableNodes = [
      ...sourceFile.getFunctions(),
      ...sourceFile.getDescendantsOfKind(SyntaxKind.MethodDeclaration)
    ];

    for (const callable of callableNodes) {
      const caller = functionName(callable);
      if (caller === null) {
        continue;
      }

      for (const callExpression of callable.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const descriptor = callDescriptor(callExpression);
        if (descriptor !== null && descriptor.callee !== caller) {
          const call: ParsedCall = {
            caller,
            callee: descriptor.callee,
            ...(descriptor.qualifier !== undefined ? { qualifier: descriptor.qualifier } : {})
          };
          result.callGraph.push(call);
        }
      }
    }

    return result;
  } catch {
    return emptyParseResult();
  } finally {
    if (sourceFile !== null) {
      sharedProject.removeSourceFile(sourceFile);
    }
  }
};
