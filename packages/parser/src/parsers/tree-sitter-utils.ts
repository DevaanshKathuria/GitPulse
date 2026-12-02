import Parser, { type SyntaxNode, type Tree } from "tree-sitter";

export const nodeLine = (node: SyntaxNode): number => node.startPosition.row + 1;
export const nodeEndLine = (node: SyntaxNode): number => node.endPosition.row + 1;

export const walk = (node: SyntaxNode, visit: (current: SyntaxNode) => void): void => {
  visit(node);

  for (const child of node.namedChildren) {
    walk(child, visit);
  }
};

export const fieldText = (node: SyntaxNode, fieldName: string): string | null => {
  return node.childForFieldName(fieldName)?.text ?? null;
};

export const parseTree = (language: unknown, content: string): Tree => {
  const parser = new Parser();
  parser.setLanguage(language as Parser.Language);
  return parser.parse(content);
};
