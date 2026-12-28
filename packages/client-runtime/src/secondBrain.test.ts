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
