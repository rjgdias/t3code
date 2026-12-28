import {
  buildDocJson,
  serializeEditorDoc,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import {
  followTeammateChips,
  markTeammateChips,
  readTeammateChips,
} from "@t3tools/client-runtime/composer-editor/teammate-chips";
import { newTeammateMention } from "@t3tools/client-runtime/teammate-mentions";
import { TeammateId } from "@t3tools/contracts/teammate";
import { getSchemaByResolvedExtensions, Node, resolveExtensions } from "@tiptap/core";
import { history, undo } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vite-plus/test";

const schema = getSchemaByResolvedExtensions(
  resolveExtensions([
    StarterKit,
    Node.create({
      name: "composer-mention",
      group: "inline",
      inline: true,
      atom: true,
      addAttributes: () => ({
        path: { default: "" },
        source: { default: "" },
        teammateId: { default: null },
      }),
    }),
  ]),
);
const docOf = (prompt: string) => schema.nodeFromJSON(buildDocJson(prompt, () => null));
const chipAt = (state: EditorState, index: number) => {
  const { runs } = serializeEditorDoc(state.doc);
  return runs.filter((run) => run.nodeName === "composer-mention")[index]!.pmPos;
};

/** An editor whose message calls Revisor with the mention at `start`. */
function editor(prompt: string, start: number) {
  const revisor = newTeammateMention(
    { id: TeammateId.make("revisor"), name: "Revisor" },
    "",
    start,
  );
  const plain = EditorState.create({ doc: docOf(prompt), plugins: [history()] });
  let state = plain.apply(markTeammateChips(plain, [revisor])!.setMeta("addToHistory", false));
  return {
    revisor,
    get state() {
      return state;
    },
    /** Who is called after the edit, and by the text at which place. */
    edit: (change: (tr: Transaction) => Transaction) => {
      state = state.apply(change(state.tr));
      return followTeammateChips([revisor], readTeammateChips(state.doc));
    },
    undo: () => {
      undo(state, (tr) => (state = state.apply(tr)));
      return followTeammateChips([revisor], readTeammateChips(state.doc));
    },
  };
}
const pasted = (prompt: string) => new Slice(docOf(prompt).content, 1, 1);

describe("teammate chips", () => {
  it("calls nobody after pasting a text with the same start over everything", () => {
    const draft = editor(`@"Revisor" tarefa A`, 0);
    const mentions = draft.edit((tr) =>
      tr.setSelection(new AllSelection(tr.doc)).replaceSelection(pasted(`@"Revisor" tarefa B`)),
    );
    expect(serializeEditorDoc(draft.state.doc).value).toBe(`@"Revisor" tarefa B`);
    expect(mentions).toEqual([]);
  });

  it("calls nobody after pasting the very same text over everything", () => {
    const draft = editor(`@"Revisor" tarefa A`, 0);
    expect(
      draft.edit((tr) =>
        tr.setSelection(new AllSelection(tr.doc)).replaceSelection(pasted(`@"Revisor" tarefa A`)),
      ),
    ).toEqual([]);
  });

  it.each([
    { copy: "before", at: 1, original: 1, start: 11 },
    { copy: "after", at: 3, original: 0, start: 0 },
  ])("does not hand the call to a copy pasted $copy the chip", ({ at, original, start }) => {
    const draft = editor(`@"Revisor" x`, 0);
    const copy = pasted(`@"Revisor" `);
    expect(draft.edit((tr) => tr.replace(at, at, copy))).toEqual([{ ...draft.revisor, start }]);
    const pos = chipAt(draft.state, original);
    expect(draft.edit((tr) => tr.delete(pos, pos + 1))).toEqual([]);
    expect(serializeEditorDoc(draft.state.doc).value).toContain(`@"Revisor"`);
  });

  it("keeps the call through typing, styling, splitting and moving the chip", () => {
    const draft = editor(`Oi @"Revisor" veja`, 3);
    const { revisor } = draft;
    expect(draft.edit((tr) => tr.insertText("Ei! ", 1))).toEqual([{ ...revisor, start: 7 }]);
    expect(
      draft.edit((tr) => tr.addMark(1, tr.doc.content.size - 1, schema.marks.bold!.create())),
    ).toEqual([{ ...revisor, start: 9 }]);
    expect(draft.edit((tr) => tr.split(chipAt(draft.state, 0)))).toHaveLength(1);
    const pos = chipAt(draft.state, 0);
    const chip = draft.state.doc.nodeAt(pos)!;
    expect(draft.edit((tr) => tr.delete(pos, pos + 1).insert(1, chip))).toHaveLength(1);
  });

  it("calls nobody when a dragged copy leaves two equal chips", () => {
    const draft = editor(`@"Revisor" x`, 0);
    const chip = draft.state.doc.nodeAt(chipAt(draft.state, 0))!;
    expect(draft.edit((tr) => tr.replace(3, 3, new Slice(Fragment.from(chip), 0, 0)))).toEqual([]);
  });

  it("unmarks a chip that undo brings back after its call ended", () => {
    const draft = editor(`@"Revisor" x`, 0);
    const pos = chipAt(draft.state, 0);
    draft.edit((tr) => tr.setSelection(TextSelection.create(tr.doc, pos, pos + 1)));
    expect(draft.edit((tr) => tr.deleteSelection())).toEqual([]);
    draft.undo();
    const { doc } = draft.state.apply(markTeammateChips(draft.state, [])!);
    expect(serializeEditorDoc(doc).value).toBe(`@"Revisor" x`);
    expect(readTeammateChips(doc)).toEqual([]);
  });
});
