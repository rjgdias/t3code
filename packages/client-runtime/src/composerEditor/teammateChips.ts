import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { TeammateId } from "@t3tools/contracts/teammate";

import type { TeammateMention } from "../teammateMentions.ts";
import { serializeEditorDoc } from "./richTextDoc.ts";

/** A mention chip that stands for a picked teammate, and where its text starts in the prompt. */
export type TeammateChip = Pick<TeammateMention, "teammateId" | "start">;

function mentionNodes(doc: ProseMirrorNode) {
  return serializeEditorDoc(doc).runs.flatMap((run) => {
    if (run.nodeName !== "composer-mention") return [];
    const teammateId = doc.nodeAt(run.pmPos)?.attrs.teammateId as TeammateId | null | undefined;
    return [{ pos: run.pmPos, start: run.mdStart + run.openLen, teammateId: teammateId ?? null }];
  });
}

/**
 * The picked chips still in the document. The mark sits on the chip, not on its text, so it goes
 * when the chip is deleted or replaced, and a pasted copy has none. Dragging a copy duplicates the
 * chip itself: neither counts then, since the picked one is no longer known.
 */
export function readTeammateChips(doc: ProseMirrorNode): ReadonlyArray<TeammateChip> {
  const chips = mentionNodes(doc).flatMap(({ teammateId, start }) =>
    teammateId === null ? [] : [{ teammateId, start }],
  );
  return chips.filter(
    ({ teammateId }) => chips.filter((chip) => chip.teammateId === teammateId).length === 1,
  );
}

/** Marks exactly the chips the mentions point at. Null when they are marked already. */
export function markTeammateChips(
  state: EditorState,
  mentions: ReadonlyArray<TeammateMention>,
): Transaction | null {
  const { tr } = state;
  for (const { pos, start, teammateId } of mentionNodes(state.doc)) {
    const picked = mentions.find((mention) => mention.start === start)?.teammateId ?? null;
    if (picked !== teammateId) tr.setNodeAttribute(pos, "teammateId", picked);
  }
  return tr.docChanged ? tr : null;
}

/** The mentions whose chip an edit kept, where the edit left them. */
export function followTeammateChips(
  mentions: ReadonlyArray<TeammateMention>,
  chips: ReadonlyArray<TeammateChip>,
): ReadonlyArray<TeammateMention> {
  return mentions.flatMap((mention) => {
    const chip = chips.find(({ teammateId }) => teammateId === mention.teammateId);
    return chip ? [{ ...mention, start: chip.start }] : [];
  });
}
