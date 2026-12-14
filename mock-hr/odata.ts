// A tiny subset of OData v2 query options, the way SAP SuccessFactors uses them:
//   $filter=userId eq 'E1001' and timeAccountType eq 'VACATION'
//   $select=userId,balance
//   $top=5  $skip=10  (and $skiptoken for server-side paging)
// Pure functions only: no Express here, so everything is easy to unit test.

export type Row = Record<string, string | number>;

export class ODataError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const OPERATORS = ['eq', 'ne', 'gt', 'ge', 'lt', 'le'] as const;
type Operator = (typeof OPERATORS)[number];

export type Condition = { field: string; op: Operator; value: string | number };

type Token =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'word'; value: string };

// Splits a filter into tokens: words (field names, operators, "and"),
// quoted strings ('E1001', with '' meaning one quote) and numbers.
function tokenize(input: string): Token[] {
  const pattern = /\s*(?:'((?:[^']|'')*)'|(-?\d+(?:\.\d+)?)(?![\w.])|([A-Za-z_]\w*))/y;
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    if (input.slice(index).trim() === '') break;
    pattern.lastIndex = index;
    const match = pattern.exec(input);
    if (!match) {
      throw new ODataError(
        400,
        'INVALID_FILTER',
        `Cannot read $filter near: ${input.slice(index)}`,
      );
    }
    if (match[1] !== undefined)
      tokens.push({ kind: 'string', value: match[1].replace(/''/g, "'") });
    else if (match[2] !== undefined) tokens.push({ kind: 'number', value: Number(match[2]) });
    else tokens.push({ kind: 'word', value: match[3]! });
    index = pattern.lastIndex;
  }
  return tokens;
}

// Grammar: condition ("and" condition)*   where   condition = field operator value
export function parseFilter(input: string): Condition[] {
  const tokens = tokenize(input);
  const conditions: Condition[] = [];
  let i = 0;
  const fail = (why: string): never => {
    throw new ODataError(400, 'INVALID_FILTER', `Invalid $filter: ${why}`);
  };

  while (i < tokens.length) {
    const field = tokens[i++];
    const op = tokens[i++];
    const value = tokens[i++];
    if (field?.kind !== 'word') fail('expected a field name');
    if (op?.kind !== 'word' || !OPERATORS.includes(op.value as Operator)) {
      fail(`expected one of ${OPERATORS.join(', ')}`);
    }
    if (!value || value.kind === 'word') fail("expected a value like 'E1001' or 10");
    conditions.push({
      field: field!.value as string,
      op: op!.value as Operator,
      value: value!.value,
    });

    if (i < tokens.length) {
      const joiner = tokens[i++];
      if (joiner?.kind !== 'word' || joiner.value !== 'and') fail('only "and" is supported');
      if (i === tokens.length) fail('nothing after "and"');
    }
  }
  if (conditions.length === 0) fail('empty filter');
  return conditions;
}

function compare(actual: string | number | undefined, op: Operator, expected: string | number) {
  if (actual === undefined) return false;
  switch (op) {
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'gt':
      return actual > expected;
    case 'ge':
      return actual >= expected;
    case 'lt':
      return actual < expected;
    case 'le':
      return actual <= expected;
  }
}

export function matches(row: Row, conditions: Condition[]): boolean {
  return conditions.every((c) => compare(row[c.field], c.op, c.value));
}

export function checkFields(fields: string[], known: Set<string>, option: string) {
  const unknown = fields.filter((f) => !known.has(f));
  if (unknown.length > 0) {
    throw new ODataError(
      400,
      'INVALID_PROPERTY',
      `Unknown property in ${option}: ${unknown.join(', ')}`,
    );
  }
}

export function parseSelect(input: string): string[] {
  const fields = input
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (fields.length === 0) throw new ODataError(400, 'INVALID_SELECT', '$select is empty');
  return fields;
}

export function pick(row: Row, fields: string[] | undefined): Row {
  if (!fields) return { ...row };
  return Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]!]));
}

export function parseCount(name: string, input: string | undefined, fallback: number): number {
  if (input === undefined) return fallback;
  if (!/^\d+$/.test(input))
    throw new ODataError(400, 'INVALID_PARAMETER', `${name} must be a whole number`);
  return Number(input);
}
