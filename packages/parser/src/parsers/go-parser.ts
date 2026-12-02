import Go from "tree-sitter-go";
import { emptyParseResult, type ParseResult } from "../types.js";
import { fieldText, nodeEndLine, nodeLine, parseTree, walk } from "./tree-sitter-utils.js";

const cleanImportPath = (text: string): string => text.replace(/^"/, "").replace(/"$/, "");

export const parseGo = (content: string): ParseResult => {
  try {
    const tree = parseTree(Go, content);
    const result = emptyParseResult();

    walk(tree.rootNode, (node) => {
      if (node.type === "function_declaration" || node.type === "method_declaration") {
        const name = fieldText(node, "name");
        if (name === null) {
          return;
        }

        const isExported = /^[A-Z]/.test(name);
        result.functions.push({
          name,
          startLine: nodeLine(node),
          endLine: nodeEndLine(node),
          params: [],
          isExported
        });

        if (isExported) {
          result.exports.push({ name, type: "function" });
        }
      }

      if (node.type === "type_spec") {
        const name = fieldText(node, "name");
        const hasStruct = node.namedChildren.some((child) => child.type === "struct_type");

        if (name !== null && hasStruct) {
          const isExported = /^[A-Z]/.test(name);
          result.classes.push({
            name,
            startLine: nodeLine(node),
            endLine: nodeEndLine(node),
            isExported
          });

          if (isExported) {
            result.exports.push({ name, type: "class" });
          }
        }
      }

      if (node.type === "import_spec") {
        const pathNode = node.childForFieldName("path");
        if (pathNode !== null) {
          const source = cleanImportPath(pathNode.text);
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
