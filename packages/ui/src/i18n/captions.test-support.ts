// Finds captions written into the code instead of the dictionaries. Used by the tests only.
import ts from 'typescript';

/** Attributes and props whose value is read or heard by the student. */
const SPOKEN = new Set([
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'title',
  'placeholder',
  'alt',
  'label',
  'description',
  'hint',
  'heading',
  'note',
  'error',
  'meta',
]);
const WORD = /\p{L}{2,}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
/** «Try again.», «Couldn’t save», «AI tutor», «Send»: not a class list or an id in lower case. */
const SENTENCE = /^\p{Lu}\p{L}*(['’]\p{Ll}+)?,? \p{L}/u;
const CAPITALIZED = /^\p{Lu}\p{Ll}+[.…!?]?$/u;

/** A class or an id: `text-fg`. */
const SLUG = /^[a-z\d]+(-[a-z\d]+)+$/;
const CHOICES = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** Text of a literal or of the fixed parts of a template. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return null;
  return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' … ');
}

/** Literals an expression can evaluate to: `a ? 'x' : 'y'`, `a ?? 'x'`, `a && 'x'`, `('x')`. */
function results(node: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return results(node.expression);
  }
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(results);
  if (ts.isBinaryExpression(node)) {
    // A comparison gives no text.
    const gives = CHOICES.has(node.operatorToken.kind);
    return gives ? [node.left, node.right].flatMap(results) : [];
  }
  return [node];
}

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

/** `event.key === 'Enter'`, `case 'Enter':`, `type Key = 'Enter'`, `{ 'Enter': … }`: a value of code. */
function isCompared(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return COMPARISONS.has(parent.operatorToken.kind);
  if (ts.isPropertyAssignment(parent)) return parent.name === node;
  return ts.isCaseClause(parent) || ts.isLiteralTypeNode(parent);
}

/** Diagnostics for a developer are English and are not shown. */
function isDiagnostic(node: ts.Node): boolean {
  const { parent } = node;
  if (parent === undefined || ts.isStatement(node)) return false;
  if (ts.isNewExpression(node)) return /Error$/.test(node.expression.getText());
  if (ts.isCallExpression(node)) return /^console\./.test(node.expression.getText());
  return isDiagnostic(parent);
}

/** `line: text` of every caption in the source that does not come from a dictionary. */
export function hardcodedCaptions(
  fileName: string,
  source: string,
  /** What is the same in every language. */
  allowed: ReadonlySet<string> = new Set(),
): string[] {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found = new Map<ts.Node, string>();
  const report = (node: ts.Node, pattern: RegExp) => {
    const text = literalText(node)?.replace(/\s+/g, ' ').trim();
    if (text === undefined || !pattern.test(text) || SLUG.test(text)) return;
    if (allowed.has(text) || isDiagnostic(node)) return;
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.set(node, `${line + 1}: ${text}`);
  };
  const visit = (node: ts.Node) => {
    report(node, CYRILLIC);
    if (ts.isJsxText(node)) report(node, WORD);
    else {
      report(node, SENTENCE);
      if (ts.isStringLiteralLike(node) && !isCompared(node)) report(node, CAPITALIZED);
    }
    if (ts.isJsxExpression(node) && node.expression) {
      const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText(file) : null;
      if (attribute === null || SPOKEN.has(attribute)) {
        for (const result of results(node.expression)) report(result, WORD);
      }
    }
    if (ts.isJsxAttribute(node) && node.initializer && SPOKEN.has(node.name.getText(file))) {
      report(node.initializer, WORD);
    }
    // `{ label: 'Home' }`: the same props collected in an object first.
    if (ts.isPropertyAssignment(node) && SPOKEN.has(node.name.getText(file))) {
      for (const result of results(node.initializer)) report(result, WORD);
    }
    // `document.title = 'Tutor'`
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      SPOKEN.has(node.left.name.text)
    ) {
      for (const result of results(node.right)) report(result, WORD);
    }
    // `setAttribute('aria-label', 'close')`
    if (ts.isCallExpression(node) && /\.setAttribute$/.test(node.expression.getText(file))) {
      const [name, value] = node.arguments;
      if (name && value && ts.isStringLiteralLike(name) && SPOKEN.has(name.text)) {
        for (const result of results(value)) report(result, WORD);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...found.values()];
}
