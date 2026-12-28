import { TEAMMATE_MEMORY_ARCHIVE, TEAMMATE_MEMORY_ROOT } from "@t3tools/contracts/secondBrain";
import type { Teammate } from "@t3tools/contracts/teammate";

import { isNoteSegment, nameKey } from "../secondBrain/notePaths.ts";

/** The teammate's name as a folder Windows, macOS and note links all accept. */
const folderName = (name: string): string => {
  const cleaned = name
    .toWellFormed()
    .normalize("NFC")
    .replaceAll(/[\\/:<>"|?*[\]#^\p{Cc}]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .replace(/^[. ]+/, "")
    .replace(/[. ]+$/, "");
  if (cleaned === "") return "Colega";
  return isNoteSegment(cleaned) ? cleaned : `Colega ${cleaned}`;
};

/** The first folder for this name that is not taken: `Colegas/Lia`, then `Colegas/Lia 2`. */
export function freeMemoryFolder(name: string, isTaken: (folder: string) => boolean): string {
  const base = `${TEAMMATE_MEMORY_ROOT}/${folderName(name)}`;
  for (let count = 1; ; count += 1) {
    const folder = count === 1 ? base : `${base} ${count}`;
    if (!isTaken(folder)) return folder;
  }
}

export const memoryFolderOf = (teammate: Pick<Teammate, "name" | "memoryFolder">): string =>
  teammate.memoryFolder ?? freeMemoryFolder(teammate.name, () => false);

export const memoryArchiveOf = (folder: string): string => `${folder}/${TEAMMATE_MEMORY_ARCHIVE}`;

/** Gives teammates saved before memory existed a folder. The same list always gets the same ones. */
export function withMemoryFolders(teammates: ReadonlyArray<Teammate>): ReadonlyArray<Teammate> {
  const taken = new Set(
    teammates.flatMap(({ memoryFolder }) =>
      memoryFolder === undefined ? [] : [nameKey(memoryFolder)],
    ),
  );
  return teammates.map((teammate) => {
    if (teammate.memoryFolder !== undefined) return teammate;
    const memoryFolder = freeMemoryFolder(teammate.name, (folder) => taken.has(nameKey(folder)));
    taken.add(nameKey(memoryFolder));
    return { ...teammate, memoryFolder };
  });
}
