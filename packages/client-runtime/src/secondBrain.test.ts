import type { SecondBrainGraph } from "@t3tools/contracts/secondBrain";
import { describe, expect, it } from "vite-plus/test";

import {
  draftAfterDiskChange,
  draftAfterSave,
  draftOverConflict,
  hidesNewerNote,
  isDraftChanged,
  notePathFromLink,
  notePathFromName,
  startNoteDraft,
} from "./secondBrain.ts";
import {
  filterNoteGraph,
  graphAroundNote,
  makeNoteGraph,
  samePoint,
  shownNoteLinks,
  NO_NOTE_GRAPH_FILTER,
  type NoteGraphFilter,
} from "./secondBrainGraph.ts";

const disk = (contents: string) => ({ contents, revision: `r:${contents}` });

describe("note drafts", () => {
  it("follows the file until the user types, then never drops what they wrote", () => {
    const clean = startNoteDraft(disk("one\r\n"));
    expect(isDraftChanged({ ...clean, text: "one\n" })).toBe(false);
    expect(draftAfterDiskChange(clean, disk("two"))).toEqual(startNoteDraft(disk("two")));

    const edited = { ...clean, text: "mine" };
    const conflicted = draftAfterDiskChange(edited, disk("two"));
    expect(conflicted).toEqual({ ...edited, conflict: disk("two") });
    expect(draftOverConflict(conflicted)).toEqual({
      base: disk("two"),
      text: "mine",
      conflict: undefined,
    });
    expect(draftAfterDiskChange(edited, null)).toEqual({ ...edited, conflict: null });
  });

  it("does not take its own save for someone else's change", () => {
    const edited = { ...startNoteDraft(disk("one")), text: "mine and more" };
    const echoed = draftAfterDiskChange(edited, disk("mine"));
    expect(draftAfterSave(echoed, disk("mine"))).toEqual({
      base: disk("mine"),
      text: "mine and more",
      conflict: undefined,
    });
  });
});

it("places a new note beside the note that links to it", () => {
  expect(notePathFromLink("Ideia#Parte", "Projetos/Casa.md")).toBe("Projetos/Ideia.md");
  expect(notePathFromLink("Outros/Ideia", "Projetos/Casa.md")).toBe("Outros/Ideia.md");
  expect(notePathFromLink("#Parte", "Casa.md")).toBe(null);
  expect(notePathFromName("Projetos", " Casa.md ")).toBe("Projetos/Casa.md");
});

it("holds back approval only while the editor covers a newer version of the note", () => {
  const edit = { text: "mine", revision: "r1" };
  expect(hidesNewerNote(edit, true, "r1")).toBe(false);
  expect(hidesNewerNote(edit, true, "r2")).toBe(true);
  expect(hidesNewerNote(edit, true, null)).toBe(true);
  // The comparison shows the newer version, so it can be answered there.
  expect(hidesNewerNote(edit, false, "r2")).toBe(false);
  expect(hidesNewerNote(null, true, "r2")).toBe(false);
});

const graph: SecondBrainGraph = {
  paths: ["Casa/A.md", "Casa/B.md", "Casa/fundo/C.md", "D.md", "Só.md"],
  titles: ["Início", null, null, null, null],
  missing: ["Falta"],
  // A→B, B→A, B→C, C→D, D→Falta
  links: [0, 1, 1, 0, 1, 2, 2, 3, 3, 5],
  tags: ["projeto/casa", "obra"],
  noteTags: [0, 0, 1, 1, 2, 1],
  partial: false,
  truncated: false,
};

describe("note graph", () => {
  it("cuts the graph to the notes within one or two links", () => {
    const near = graphAroundNote(graph, "Casa/A.md", 1)!;
    expect(near.graph).toMatchObject({ paths: ["Casa/A.md", "Casa/B.md"], missing: [] });
    expect(near.graph.links).toEqual([0, 1, 1, 0]);
    expect(makeNoteGraph(near.graph).lines).toEqual(Uint32Array.of(0, 1));
    const far = graphAroundNote(graph, "D.md", 2)!;
    expect(far.graph.paths).toEqual(["Casa/B.md", "Casa/fundo/C.md", "D.md"]);
    expect(far.graph.missing).toEqual(["Falta"]);
    expect(far.graph.links).toEqual([0, 1, 1, 2, 2, 3]);
    expect(far.graph.noteTags).toEqual([0, 1, 1, 1]);
    expect(far.levels).toEqual([2, 1, 0, 1]);
  });

  it("combines filters, and shows a missing note by its name or with one that links to it", () => {
    const model = makeNoteGraph(graph);
    const shown = (filter: Partial<NoteGraphFilter>) =>
      [...filterNoteGraph(model, { ...NO_NOTE_GRAPH_FILTER, ...filter })].join("");
    expect(shown({})).toBe("111111");
    expect(shown({ unlinked: false })).toBe("111101");
    expect(shown({ missing: false })).toBe("111110");
    expect(shown({ text: "inicio" })).toBe("100000");
    expect(shown({ text: "falta" })).toBe("000001");
    expect(shown({ text: "falta", folder: "Casa" })).toBe("000000");
    expect(shown({ folder: "Casa" })).toBe("111000");
    expect(shown({ folder: "Casa", tag: "Obra", text: "c.md" })).toBe("001000");
    expect(shown({ tag: "projeto" })).toBe("100000");
  });

  it("finds a note again by its name when the numbers moved", () => {
    const before = makeNoteGraph(graph);
    const after = makeNoteGraph({ ...graph, paths: ["Casa/0.md", ...graph.paths], links: [] });
    const all = new Uint8Array(after.size).fill(1);
    expect(samePoint(before, 0, after, all)).toBe(1);
    expect(samePoint(before, 5, after, all)).toBe(6);
    expect(samePoint(before, 0, after, new Uint8Array(after.size))).toBeNull();
    expect(samePoint(after, 0, before, all)).toBeNull();
  });

  it("leaves what the filter hides out of a note's links", () => {
    const model = makeNoteGraph(graph);
    const all = filterNoteGraph(model, NO_NOTE_GRAPH_FILTER);
    const existing = filterNoteGraph(model, { ...NO_NOTE_GRAPH_FILTER, missing: false });
    expect(shownNoteLinks(model, all, 3)).toEqual({ outgoing: [5], incoming: [2] });
    expect(shownNoteLinks(model, existing, 3)).toEqual({ outgoing: [], incoming: [2] });
  });
});
