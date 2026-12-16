import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EditorContext } from "../../editor/index.ts";
import { click, makeGridContext } from "../../editor/tools/__tests__/toolTestFixtures.ts";
import { RibbonSection } from "../InspectorSections.tsx";
import { ModeBar } from "../ToolRail.tsx";

/** Static rendering reads each store's initial state. */
function liveContext(ctx: EditorContext): EditorContext {
  return {
    ...ctx,
    doc: Object.assign(Object.create(ctx.doc), { ...ctx.doc, getInitialState: ctx.doc.getState }),
    ui: Object.assign(Object.create(ctx.ui), { ...ctx.ui, getInitialState: ctx.ui.getState }),
  };
}

describe("strand width controls", () => {
  test("the Width brush has a slider, and Reset widths shows once a strand has its own width", () => {
    const { ctx, controller } = makeGridContext();
    const ribbon = () => renderToStaticMarkup(createElement(RibbonSection, { ctx: liveContext(ctx) }));
    const modes = () => renderToStaticMarkup(createElement(ModeBar, { ctx: liveContext(ctx) }));
    expect(ribbon()).not.toContain("Reset widths");
    expect(modes()).not.toContain("Width brush");

    ctx.ui.getState().setActiveTool("strand");
    ctx.ui.getState().setStrandMode("width");
    expect(modes()).toContain("Width brush");
    click(controller, { x: 106, y: 56 });
    expect(ribbon()).toContain("Reset widths");
  });
});
