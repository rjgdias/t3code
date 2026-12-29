import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type SecondBrainError,
  SecondBrainPathInvalidError,
  type SecondBrainSuggestion,
  type SecondBrainSuggestionSource,
  type SecondBrainWriteResult,
} from "@t3tools/contracts/secondBrain";
import {
  type Teammate,
  TEAMMATE_MEMORY_MAX_BYTES,
  TEAMMATE_MEMORY_NOTE_LIMIT,
  TeammateError,
  type TeammateId,
  type TeammateMemory as TeammateMemoryState,
  type TeammateSetMemoryArchivedInput,
} from "@t3tools/contracts/teammate";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { isNoteSegment, isPortablePath, nameKey } from "../secondBrain/notePaths.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import { composeMemory, memoryNote } from "./composeMemory.ts";
import { freeMemoryFolder, memoryArchiveOf, memoryFolderOf } from "./memoryFolder.ts";
import { TEAMMATE_MEMORY_UNAVAILABLE, teammateMemoryInstructions } from "./standingInstructions.ts";
import * as TeammateStore from "./TeammateStore.ts";

/** A proposal that cannot wait for the user as it is. `message` tells the agent what to change. */
export class TeammateMemoryRefusedError extends Schema.TaggedError<TeammateMemoryRefusedError>()(
  "TeammateMemoryRefusedError",
  { message: Schema.String },
) {}

export interface TeammateMemorySuggestInput {
  readonly action: "remember" | "correct" | "forget";
  /** The new note's name, for `remember`. */
  readonly name?: string | undefined;
  /** The note to correct or forget, with the revision the agent read. */
  readonly path?: string | undefined;
  readonly revision?: string | undefined;
  readonly contents?: string | undefined;
  readonly reason: string;
  readonly source: SecondBrainSuggestionSource;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}

// A turn waits for this, and a sync client can hold a file for much longer.
const READ_TIMEOUT = "3 seconds";

const refused = (message: string) => Effect.fail(new TeammateMemoryRefusedError({ message }));

const isDirectlyIn = (folder: string, path: string) => {
  const prefix = `${nameKey(folder)}/`;
  const key = nameKey(path);
  return key.startsWith(prefix) && !key.slice(prefix.length).includes("/");
};

/**
 * What teammates keep between conversations: notes in the Second Brain, in one folder each. An agent
 * only gets `suggest`, and nothing it proposes is a note before the user approves it.
 */
export class TeammateMemory extends Context.Service<
  TeammateMemory,
  {
    readonly overview: (
      id: TeammateId,
    ) => Effect.Effect<TeammateMemoryState, TeammateError | SecondBrainError>;
    /** Moves a note to the teammate's archive or back. A name taken there gets a number. */
    readonly setArchived: (
      input: TeammateSetMemoryArchivedInput,
    ) => Effect.Effect<SecondBrainWriteResult, TeammateError | SecondBrainError>;
    /** Proposes a change to the memory of the teammate this thread belongs to. */
    readonly suggest: (
      input: TeammateMemorySuggestInput,
    ) => Effect.Effect<SecondBrainSuggestion, TeammateMemoryRefusedError | SecondBrainError>;
    /** The memory block of a turn. Never fails: the teammate works without its notes too. */
    readonly instructionsFor: (teammate: Teammate) => Effect.Effect<string>;
    /**
     * A folder for a new teammate. It holds nothing yet, so nobody starts with another's memory
     * unless the user asked for it with `reuseMemory`.
     */
    readonly folderForNew: (
      teammate: Pick<Teammate, "id" | "name"> & { readonly reuseMemory?: boolean | undefined },
    ) => Effect.Effect<string>;
  }
>()("t3/teammates/TeammateMemory") {}

const make = Effect.gen(function* () {
  const brain = yield* SecondBrain.SecondBrain;
  const store = yield* TeammateStore.TeammateStore;
  /** The last block that could be composed, for a turn that starts while the notes cannot be read. */
  const lastInstructions = new Map<TeammateId, string>();

  const folderOf = Effect.fn("TeammateMemory.folderOf")(function* (id: TeammateId) {
    const teammate = (yield* store.list).find((candidate) => candidate.id === id);
    if (teammate === undefined) {
      return yield* new TeammateError({
        reason: "not-found",
        message: "This teammate no longer exists.",
      });
    }
    return memoryFolderOf(teammate);
  });

  const overview: TeammateMemory["Service"]["overview"] = Effect.fn("TeammateMemory.overview")(
    function* (id) {
      const folder = yield* folderOf(id);
      const active = yield* brain.readFolder(folder, TEAMMATE_MEMORY_NOTE_LIMIT);
      const archived = yield* brain.readFolder(memoryArchiveOf(folder), TEAMMATE_MEMORY_NOTE_LIMIT);
      const { mode, totalBytes, sentBytes } = composeMemory(active.notes, active.partial);
      return {
        folder,
        folderState: active.state,
        isDefaultFolder: active.isDefault,
        mode,
        totalBytes,
        sentBytes,
        limitBytes: TEAMMATE_MEMORY_MAX_BYTES,
        active: active.notes.map(memoryNote),
        archived: archived.notes.map(memoryNote),
        partial: active.partial || archived.partial,
      };
    },
  );

  const setArchived: TeammateMemory["Service"]["setArchived"] = Effect.fn(
    "TeammateMemory.setArchived",
  )(function* ({ id, path, revision, archived }) {
    const folder = yield* folderOf(id);
    const archive = memoryArchiveOf(folder);
    const [from, to] = archived ? [folder, archive] : [archive, folder];
    if (!isDirectlyIn(from, path)) return yield* new SecondBrainPathInvalidError({ path });
    return yield* brain.moveInto({ path, revision, folder: to });
  });

  const suggest: TeammateMemory["Service"]["suggest"] = Effect.fn("TeammateMemory.suggest")(
    function* ({ action, name, path, revision, contents = "", source, ...rest }) {
      const teammate = yield* store.findByThread(rest.threadId);
      if (teammate === undefined) {
        return yield* refused("Only a teammate's own threads can propose changes to its memory.");
      }
      const folder = memoryFolderOf(teammate);
      if (action !== "forget" && contents.trim() === "") {
        return yield* refused("Give the note's whole text in `contents`.");
      }
      if (source.kind === "external") {
        const detail = source.detail?.trim() ?? "";
        if (detail === "") {
          return yield* refused("Say in `sourceDetail` where you read it, such as the page's URL.");
        }
        if (action !== "forget" && !contents.includes(detail)) {
          return yield* refused(
            "Name the origin in the note's text too, exactly as in `sourceDetail`, so it stays clear after approval.",
          );
        }
      }
      let target: string;
      if (action === "remember") {
        const fileName = (name ?? "").trim().replace(/\.md$/i, "");
        if (!isNoteSegment(`${fileName}.md`) || !isPortablePath(fileName) || fileName === "") {
          return yield* refused(
            'Give a short `name` for the note, without a folder or any of \\ / : < > " | ? *.',
          );
        }
        target = `${folder}/${fileName}.md`;
      } else {
        if (path === undefined || revision === undefined || !isDirectlyIn(folder, path)) {
          return yield* refused(
            `Read the note with \`t3_note_read\` first, then pass its \`path\`, which starts with \`${folder}/\`, and its \`revision\`.`,
          );
        }
        target = path;
      }
      const { suggestions } = yield* brain.suggestions;
      if (suggestions.some((waiting) => nameKey(waiting.path) === nameKey(target))) {
        return yield* refused(
          "A suggestion for this note is already waiting for the user. Do not send another one.",
        );
      }
      return yield* brain.suggest({
        ...rest,
        source,
        path: target,
        contents: action === "forget" ? "" : contents,
        ...(action === "remember" ? {} : { revision }),
        ...(action === "forget" ? { archives: true } : {}),
      });
    },
  );

  const instructionsFor: TeammateMemory["Service"]["instructionsFor"] = Effect.fn(
    "TeammateMemory.instructionsFor",
  )(function* (teammate) {
    return yield* brain.readFolder(memoryFolderOf(teammate), TEAMMATE_MEMORY_NOTE_LIMIT).pipe(
      Effect.timeout(READ_TIMEOUT),
      Effect.map(({ state, notes, partial }) => {
        if (state !== "ready" && state !== "not-created") {
          // The notes of a folder the user left must not come back from here.
          lastInstructions.delete(teammate.id);
          return TEAMMATE_MEMORY_UNAVAILABLE;
        }
        const instructions = teammateMemoryInstructions(composeMemory(notes, partial));
        lastInstructions.set(teammate.id, instructions);
        return instructions;
      }),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read a teammate's memory for its turn.", {
          teammateId: teammate.id,
          cause,
        }).pipe(
          Effect.andThen(
            Effect.sync(() => lastInstructions.get(teammate.id) ?? TEAMMATE_MEMORY_UNAVAILABLE),
          ),
        ),
      ),
    );
  });

  const folderForNew: TeammateMemory["Service"]["folderForNew"] = Effect.fn(
    "TeammateMemory.folderForNew",
  )(function* ({ id, name, reuseMemory }) {
    const taken = new Set((yield* store.list).map((teammate) => nameKey(memoryFolderOf(teammate))));
    const isTaken = (folder: string) => taken.has(nameKey(folder));
    const own = memoryFolderOf({ name });
    if (reuseMemory === true && !isTaken(own)) return own;
    /** Null when the notes folder cannot say. */
    const holdsNotes = Effect.fnUntraced(function* (folder: string) {
      for (const candidate of [folder, memoryArchiveOf(folder)]) {
        const { state, notes, partial } = yield* brain.readFolder(candidate, 1);
        if (state !== "ready" && state !== "not-created") return null;
        if (notes.length > 0 || partial) return true;
      }
      const { suggestions } = yield* brain.suggestions;
      return suggestions.some(({ path }) => nameKey(path).startsWith(`${nameKey(folder)}/`));
    });
    while (true) {
      const folder = freeMemoryFolder(name, isTaken);
      const used = yield* holdsNotes(folder).pipe(
        Effect.timeout(READ_TIMEOUT),
        Effect.orElseSucceed(() => null),
      );
      if (used === false) return folder;
      if (used === null) {
        const suffix = id.replaceAll(/[^A-Za-z0-9]/g, "").slice(-8);
        return freeMemoryFolder(`${name} ${suffix}`, isTaken);
      }
      taken.add(nameKey(folder));
    }
  });

  return TeammateMemory.of({ overview, setArchived, suggest, instructionsFor, folderForNew });
});

export const layer = Layer.effect(TeammateMemory, make);
