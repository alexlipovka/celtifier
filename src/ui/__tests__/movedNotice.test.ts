import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MovedNotice } from "../MovedNotice.tsx";

const render = (hostname?: string): string => renderToStaticMarkup(createElement(MovedNotice, { hostname }));

describe("MovedNotice", () => {
  test("links the new address from the old one", () => {
    expect(render("someone.github.io")).toContain('href="https://celtifier.com/"');
  });

  test("stays away everywhere else", () => {
    for (const hostname of ["celtifier.com", "localhost", "github.io.example.com", undefined]) {
      expect(render(hostname)).toBe("");
    }
  });
});
