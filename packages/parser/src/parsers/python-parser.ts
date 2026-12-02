import Python from "tree-sitter-python";
import { emptyParseResult, type ParseResult } from "../types.js";
import { fieldText, nodeEndLine, nodeLine, parseTree, walk } from "./tree-sitter-utils.js";

const isModuleLevelDefinition = (node: Parameters<typeof walk>[0]): boolean => {
  if (node.parent?.type === "module") {
    return true;
  }

  return node.parent?.type === "decorated_definition" && node.parent.parent?.type === "module";
};

const decoratorNames = (node: Parameters<typeof walk>[0]): string[] => {
  const decoratedDefinition = node.parent?.type === "decorated_definition" ? node.parent : null;

  if (decoratedDefinition === null) {
    return [];
  }

  return decoratedDefinition.namedChildren
    .filter((child) => child.type === "decorator")
    .map((decorator) => decorator.text.replace(/^@/, "").trim());
};

const importSource = (node: Parameters<typeof walk>[0]): string | null => {
  if (node.type === "import_statement") {
    return (
      node.text
        .replace(/^import\s+/, "")
        .split(/\s+as\s+/)[0]
        ?.trim() ?? null
    );
  }

  if (node.type === "import_from_statement") {
    const moduleName = node.childForFieldName("module_name")?.text;
    const dottedName = node.namedChildren.find((child) => child.type === "dotted_name")?.text;
    const relativePrefix = node.text.match(/^from\s+(\.+)/)?.[1] ?? "";
    const target = moduleName ?? dottedName ?? "";
    if (relativePrefix.length > 0) {
      return `${relativePrefix}${target.replace(/^\.+/, "")}`;
    }
    return target.length > 0 ? target : null;
  }

  return null;
};

export const parsePython = (content: string): ParseResult => {
  try {
    const tree = parseTree(Python, content);
    const result = emptyParseResult();

    walk(tree.rootNode, (node) => {
      if (node.type === "function_definition") {
        const name = fieldText(node, "name");
        if (name === null) {
          return;
        }

        const exported = isModuleLevelDefinition(node);
        result.functions.push({
          name,
          startLine: nodeLine(node),
          endLine: nodeEndLine(node),
          params: [],
          isExported: exported,
          decorators: decoratorNames(node)
        });

        if (exported) {
          result.exports.push({ name, type: "function" });
        }
      }

      if (node.type === "class_definition") {
        const name = fieldText(node, "name");
        if (name === null) {
          return;
        }

        const exported = isModuleLevelDefinition(node);
        result.classes.push({
          name,
          startLine: nodeLine(node),
          endLine: nodeEndLine(node),
          isExported: exported
        });

        if (exported) {
          result.exports.push({ name, type: "class" });
        }
      }

      if (node.type === "import_statement" || node.type === "import_from_statement") {
        const source = importSource(node);
        if (source !== null) {
          result.imports.push({
            source,
            specifiers: [],
            isExternal: !source.startsWith(".")
          });
        }
      }
    });

    return result;
  } catch {
    return emptyParseResult();
  }
};
