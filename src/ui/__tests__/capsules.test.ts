import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { serializeProject } from "../../core/index.ts";
import { createEditorContext } from "../../editor/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import { makeGridContext } from "../../editor/tools/__tests__/toolTestFixtures.ts";
import { CapsulesSection } from "../CapsulesSection.tsx";
import { Inspector } from "../Inspector.tsx";
import { addCapsuleFromFile, deleteCapsule, renameCapsule, saveDesignAsCapsule, stampCapsule } from "../capsuleActions.ts";

/** A 2x2 grid document with an empty library; `fill` makes later writes fail. */
function setup() {
  const data = new Map<string, string>();
  let full = false;
  const { ctx } = makeGridContext();
  ctx.capsules.getState().open({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (full) {
        throw new Error("quota exceeded");
      }
      data.set(key, value);
    },
    removeItem: (key) => void data.delete(key),
  });
  return { ctx, fill: () => void (full = true) };
}

const capsulesOf = (ctx: EditorContext) => ctx.capsules.getState().capsules;
const warningOf = (ctx: EditorContext) => ctx.ui.getState().warningMessage;

function render(ctx: EditorContext): string {
  // Static rendering reads each store's initial state.
  ctx.ui.getState().setInspectorSectionOpen("capsules", true);
  (ctx.ui as { getInitialState: () => unknown }).getInitialState = ctx.ui.getState;
  const live = { ...ctx, capsules: { ...ctx.capsules, getInitialState: ctx.capsules.getState } };
  return renderToStaticMarkup(createElement(CapsulesSection, { ctx: live }));
}

describe("Capsules section", () => {
  test("is in the inspector and says what it is for while empty", () => {
    const { ctx } = setup();
    expect(renderToStaticMarkup(createElement(Inspector, { ctx, fitToView: () => {} }))).toContain("<span>Capsules</span>");
    const html = render(ctx);
    expect(html).toContain("Save a design here to stamp copies of it into other designs.");
    expect(html).toContain("Add from file…");
    expect(html).not.toContain("<li");
  });

  test("lists each capsule with a thumbnail and buttons named after it", () => {
    const { ctx } = setup();
    saveDesignAsCapsule(ctx, "Ring & co");
    const html = render(ctx);
    expect(html).not.toContain("Save a design here");
    expect(html).toContain("<svg");
    for (const action of ["Stamp", "Rename", "Delete"]) {
      expect(html).toContain(`aria-label="${action} Ring &amp; co"`);
    }
    // The outline of a 2x2 grid of 100-unit cells: eight edges around a 200-unit square.
    expect(html.match(/studio-capsule-thumb.*? d="([^"]*)"/)![1]!.match(/M/g)).toHaveLength(8);
  });

  test("an empty design cannot be saved", () => {
    const { ctx } = setup();
    const project = ctx.doc.getState().project;
    const empty = createEditorContext({ ...project, vertices: [], faces: [], edgeStates: [] });
    expect(render(empty)).toContain("Draw or generate a design to save it.");
    expect(render(ctx)).not.toContain("Draw or generate");
  });
});

describe("capsule actions", () => {
  test("save keeps the design as it is now", () => {
    const { ctx } = setup();
    expect(saveDesignAsCapsule(ctx, "Ring")).toBe(true);
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 7 });
    expect(capsulesOf(ctx)[0]).toMatchObject({ name: "Ring" });
    expect(capsulesOf(ctx)[0]!.project.faces).toHaveLength(4);
    expect(capsulesOf(ctx)[0]!.project.ribbon.ribbonWidth).not.toBe(7);
  });

  test("stamp stages the capsule without touching the document", () => {
    const { ctx } = setup();
    saveDesignAsCapsule(ctx, "Ring");
    stampCapsule(ctx, capsulesOf(ctx)[0]!);
    expect(ctx.transient.getState().stampDraft?.source).toBe(capsulesOf(ctx)[0]!.project);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("rename and delete change the list", () => {
    const { ctx } = setup();
    saveDesignAsCapsule(ctx, "Ring");
    const { id } = capsulesOf(ctx)[0]!;
    expect(renameCapsule(ctx, id, "Knot")).toBe(true);
    expect(render(ctx)).toContain('aria-label="Stamp Knot"');
    expect(deleteCapsule(ctx, id)).toBe(true);
    expect(render(ctx)).toContain("Save a design here");
  });

  test("a full storage leaves a warning, which the next success clears", () => {
    const { ctx, fill } = setup();
    ctx.ui.getState().setWarningMessage("old");
    saveDesignAsCapsule(ctx, "Ring");
    expect(warningOf(ctx)).toBeNull();
    fill();
    expect(saveDesignAsCapsule(ctx, "Second")).toBe(false);
    expect(warningOf(ctx)).toContain("quota exceeded");
    expect(capsulesOf(ctx)).toHaveLength(1);
  });

  test("a project file is added under its file name; a bad one only warns", async () => {
    const { ctx } = setup();
    const json = serializeProject(ctx.doc.getState().project);
    await addCapsuleFromFile(ctx, new File([json], "corner.piece.JSON"));
    await addCapsuleFromFile(ctx, new File([json], ".json"));
    expect(capsulesOf(ctx).map((c) => c.name)).toEqual(["corner.piece", "Capsule"]);
    expect(ctx.transient.getState().stampDraft).toBeNull();

    await addCapsuleFromFile(ctx, new File(["nope"], "bad.json"));
    expect(warningOf(ctx)).toContain("Invalid project JSON");
    await addCapsuleFromFile(ctx, { name: "x.json", text: () => Promise.reject(new Error("gone")) });
    expect(warningOf(ctx)).toBe("gone");
    expect(capsulesOf(ctx)).toHaveLength(2);
  });

  test("with faces selected, saving keeps only those faces and the form says so", () => {
    const { ctx } = setup();
    const { project } = ctx.doc.getState();
    expect(render(ctx)).toContain("Name this design");
    ctx.transient.getState().setSelectedVertexIds(project.faces[0]!.vertexIds);
    const live = { ...ctx, transient: { ...ctx.transient, getInitialState: ctx.transient.getState } };
    expect(render(live)).toContain("Name this selection");

    expect(saveDesignAsCapsule(ctx, "Corner")).toBe(true);
    const saved = capsulesOf(ctx)[0]!.project;
    expect(saved.faces).toHaveLength(1);
    expect(saved.vertices).toHaveLength(4);
    expect(saved.generator).toBeUndefined();
    expect(ctx.doc.getState().project).toBe(project);
  });
});
