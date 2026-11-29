/**
 * Safe Recursive-Descent AST Evaluator for RPG Desk Sheet Formulas (Zero `eval` / `Function`).
 * Supports numbers, variables (`for`, `des`, `@for`), `+ - * /`, parentheses, unary `+/-`,
 * and functions: `floor`, `ceil`, `round`, `min`, `max`, `abs`, `mod` (Old Dragon attribute modifier).
 */

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; name: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

export type ASTNode =
  | { kind: 'literal'; value: number }
  | { kind: 'variable'; name: string }
  | { kind: 'unary'; op: '+' | '-'; expr: ASTNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: ASTNode; right: ASTNode }
  | { kind: 'call'; fn: string; args: ASTNode[] };

const ALLOWED_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  floor: (x = 0) => Math.floor(x),
  ceil: (x = 0) => Math.ceil(x),
  round: (x = 0) => Math.round(x),
  abs: (x = 0) => Math.abs(x),
  min: (...args) => (args.length ? Math.min(...args) : 0),
  max: (...args) => (args.length ? Math.max(...args) : 0),
  // Old Dragon / classic OSR standard modifier: floor((attr - 10) / 2)
  mod: (attr = 10) => Math.floor((attr - 10) / 2),
};

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dots = 0;
      while (i < input.length && /[0-9.]/.test(input[i]!)) {
        if (input[i] === '.') dots++;
        if (dots > 1) throw new Error(`Número inválido próximo de "${numStr}."`);
        numStr += input[i++];
      }
      const parsed = Number(numStr);
      if (Number.isNaN(parsed)) throw new Error(`Número inválido: "${numStr}"`);
      tokens.push({ type: 'number', value: parsed });
      continue;
    }

    if (/[a-zA-Z_@]/.test(ch)) {
      let ident = '';
      if (ch === '@') i++; // allow optional @field_key syntax
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i]!)) {
        ident += input[i++];
      }
      if (!ident) throw new Error('Identificador vazio após "@"');
      tokens.push({ type: 'ident', name: ident.toLowerCase() });
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }

    throw new Error(`Caractere não suportado na fórmula: "${ch}"`);
  }

  return tokens;
}

export function parseFormula(expression: string): ASTNode {
  const tokens = tokenize(expression);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpression(): ASTNode {
    let node = parseTerm();
    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
        consume();
        node = { kind: 'binary', op: next.value, left: node, right: parseTerm() };
      } else {
        break;
      }
    }
    return node;
  }

  function parseTerm(): ASTNode {
    let node = parseUnary();
    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '*' || next.value === '/')) {
        consume();
        node = { kind: 'binary', op: next.value, left: node, right: parseUnary() };
      } else {
        break;
      }
    }
    return node;
  }

  function parseUnary(): ASTNode {
    const next = peek();
    if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
      consume();
      return { kind: 'unary', op: next.value, expr: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary(): ASTNode {
    const tok = consume();
    if (!tok) throw new Error('Fórmula incompleta');

    if (tok.type === 'number') {
      return { kind: 'literal', value: tok.value };
    }

    if (tok.type === 'ident') {
      if (peek()?.type === 'lparen') {
        consume(); // '('
        const args: ASTNode[] = [];
        if (peek()?.type !== 'rparen') {
          args.push(parseExpression());
          while (peek()?.type === 'comma') {
            consume();
            args.push(parseExpression());
          }
        }
        if (consume()?.type !== 'rparen') {
          throw new Error(`Parêntese de fechamento esperado na função "${tok.name}"`);
        }
        if (!(tok.name in ALLOWED_FUNCTIONS)) {
          throw new Error(`Função desconhecida na fórmula: "${tok.name}"`);
        }
        return { kind: 'call', fn: tok.name, args };
      }
      return { kind: 'variable', name: tok.name };
    }

    if (tok.type === 'lparen') {
      const inner = parseExpression();
      if (consume()?.type !== 'rparen') {
        throw new Error('Parêntese de fechamento ")" esperado');
      }
      return inner;
    }

    throw new Error('Expressão inválida na fórmula');
  }

  const ast = parseExpression();
  if (pos < tokens.length) {
    throw new Error('Tokens extras inesperados ao final da fórmula');
  }
  return ast;
}

export function extractDependencies(ast: ASTNode, out = new Set<string>()): string[] {
  switch (ast.kind) {
    case 'literal':
      break;
    case 'variable':
      out.add(ast.name);
      break;
    case 'unary':
      extractDependencies(ast.expr, out);
      break;
    case 'binary':
      extractDependencies(ast.left, out);
      extractDependencies(ast.right, out);
      break;
    case 'call':
      for (const arg of ast.args) extractDependencies(arg, out);
      break;
  }
  return [...out];
}

export function evaluateAST(ast: ASTNode, context: Record<string, number>): number {
  switch (ast.kind) {
    case 'literal':
      return ast.value;
    case 'variable':
      return Number.isFinite(context[ast.name]) ? context[ast.name]! : 0;
    case 'unary': {
      const val = evaluateAST(ast.expr, context);
      return ast.op === '-' ? -val : val;
    }
    case 'binary': {
      const left = evaluateAST(ast.left, context);
      const right = evaluateAST(ast.right, context);
      if (ast.op === '+') return left + right;
      if (ast.op === '-') return left - right;
      if (ast.op === '*') return left * right;
      return right === 0 ? 0 : left / right;
    }
    case 'call': {
      const fn = ALLOWED_FUNCTIONS[ast.fn];
      if (!fn) throw new Error(`Função não permitida: "${ast.fn}"`);
      const evaluatedArgs = ast.args.map((arg) => evaluateAST(arg, context));
      return fn(...evaluatedArgs);
    }
  }
}

export function evaluateFormula(expression: string, context: Record<string, number>): number {
  const normalizedContext: Record<string, number> = {};
  for (const [k, v] of Object.entries(context)) {
    normalizedContext[k.toLowerCase()] = v;
  }
  const ast = parseFormula(expression);
  return evaluateAST(ast, normalizedContext);
}
