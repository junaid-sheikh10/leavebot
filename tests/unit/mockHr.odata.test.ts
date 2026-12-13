import { describe, expect, it } from 'vitest';
import {
  matches,
  ODataError,
  parseCount,
  parseFilter,
  parseSelect,
  pick,
} from '../../mock-hr/odata';

describe('parseFilter', () => {
  it('reads one condition', () => {
    expect(parseFilter("userId eq 'E1001'")).toEqual([
      { field: 'userId', op: 'eq', value: 'E1001' },
    ]);
  });

  it('reads conditions joined by "and", with numbers', () => {
    expect(parseFilter("country eq 'DE' and balance gt 10")).toEqual([
      { field: 'country', op: 'eq', value: 'DE' },
      { field: 'balance', op: 'gt', value: 10 },
    ]);
  });

  it("reads '' inside a string as one quote", () => {
    expect(parseFilter("lastName eq 'O''Brien'")[0]?.value).toBe("O'Brien");
  });

  it.each([
    ["userId 'E1001'", 'missing operator'],
    ["userId like 'E1001'", 'unsupported operator'],
    ["userId eq 'E1001' or country eq 'DE'", '"or" is not supported'],
    ["userId eq 'E1001' and", 'nothing after "and"'],
    ['userId eq', 'missing value'],
    ["userId eq 'E1001", 'unclosed quote'],
    ['', 'empty filter'],
  ])('rejects %j (%s) with a 400', (input) => {
    expect(() => parseFilter(input)).toThrow(ODataError);
    try {
      parseFilter(input);
    } catch (err) {
      expect((err as ODataError).status).toBe(400);
    }
  });
});

describe('matches', () => {
  const row = { userId: 'E1001', balance: 8 };
  it('checks every condition', () => {
    expect(matches(row, parseFilter("userId eq 'E1001' and balance ge 8"))).toBe(true);
    expect(matches(row, parseFilter("userId eq 'E1001' and balance gt 8"))).toBe(false);
  });
  it('never matches a field the row does not have', () => {
    expect(matches(row, parseFilter("country eq 'DE'"))).toBe(false);
  });
});

describe('parseSelect and pick', () => {
  it('keeps only the selected fields', () => {
    const fields = parseSelect(' userId , balance ');
    expect(pick({ userId: 'E1001', balance: 8, unit: 'DAYS' }, fields)).toEqual({
      userId: 'E1001',
      balance: 8,
    });
  });
});

describe('parseCount', () => {
  it('uses the fallback when missing and rejects non-numbers', () => {
    expect(parseCount('$top', undefined, 7)).toBe(7);
    expect(parseCount('$top', '3', 7)).toBe(3);
    expect(() => parseCount('$top', '-1', 7)).toThrow(/whole number/);
    expect(() => parseCount('$top', 'abc', 7)).toThrow(/whole number/);
  });
});
