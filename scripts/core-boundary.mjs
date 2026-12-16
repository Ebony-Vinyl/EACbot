import { posix } from "node:path";
import ts from "typescript";

export const isCoreSource = file => /^core\/.+\.[cm]?[jt]sx?$/.test(file);

function moduleTarget(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (!ts.isCallExpression(node)) return;
  const callee = node.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) return node.arguments[0];
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    && ((callee.expression.text === "require" && callee.name.text === "resolve")
      || (callee.expression.text === "module" && callee.name.text === "require"))) return node.arguments[0];
}

export function coreImports(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const problems = [];
  function check(target, pos) {
    const specifier = target.replaceAll("\\", "/").split(/[?#]/, 1)[0];
    const path = specifier.startsWith(".") ? posix.join(posix.dirname(file), specifier) : posix.normalize(specifier);
    if (!/^\/?server(?:\/|$)/.test(path)) return;
    const { line, character } = source.getLineAndCharacterOfPosition(pos);
    problems.push(`${file}:${line + 1}:${character + 1} imports ${target} — core must not depend on server`);
  }
  function checkNode(node) {
    if (ts.isStringLiteralLike(node)) check(node.text, node.getStart(source));
    else if (ts.isTemplateExpression(node)) check(node.head.text, node.getStart(source));
  }
  function visit(node) {
    const target = moduleTarget(node);
    if (target) checkNode(target);
    if (ts.isPropertyAssignment(node) && node.name.text === "setupFiles") {
      if (ts.isArrayLiteralExpression(node.initializer)) node.initializer.elements.forEach(checkNode);
      else checkNode(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  for (const ref of source.referencedFiles) check(ref.fileName, ref.pos);
  visit(source);
  return problems;
}
