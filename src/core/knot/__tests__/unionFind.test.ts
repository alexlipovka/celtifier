import { describe, expect, test } from "bun:test";
import { UnionFind } from "../unionFind.ts";

describe("UnionFind", () => {
  test("merges disjoint sets, reports merge boolean, and preserves min-index root", () => {
    const uf = new UnionFind(5);
    expect(uf.find(0)).toBe(0);
    expect(uf.find(4)).toBe(4);

    expect(uf.union(3, 1)).toBe(true);
    expect(uf.find(3)).toBe(1);
    expect(uf.find(1)).toBe(1);
    expect(uf.union(1, 3)).toBe(false);

    expect(uf.union(4, 3)).toBe(true);
    expect(uf.find(4)).toBe(1);
    expect(uf.find(2)).toBe(2);
  });
});
