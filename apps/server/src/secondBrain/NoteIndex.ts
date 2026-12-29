// oxlint-disable effecttsgo/node-builtin-import -- joins paths scanned with node:fs
import * as NodePath from "node:path";

import {
  SECOND_BRAIN_BACKLINK_LIMIT,
  SECOND_BRAIN_NOTE_MAX_BYTES,
  SECOND_BRAIN_SEARCH_LIMIT,
  SECOND_BRAIN_TAG_LIMIT,
  type SecondBrainGraph,
  type SecondBrainListEntry,
  type SecondBrainNoteRef,
  type SecondBrainSearchResult,
  type SecondBrainTagsResult,
} from "@t3tools/contracts/secondBrain";
import { isTagWithin, noteTagKey } from "@t3tools/shared/noteTags";
import { foldSearchText } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { type makeReader, type ScannedNote, scanNotes } from "./NoteFiles.ts";
import { buildNoteGraph, graphRevision } from "./NoteGraph.ts";
import { makeRelinker } from "./noteRelink.ts";
import {
  fileTitle,
  makeLinkResolver,
  noteLinkTargets,
  noteTags,
  noteTitle,
  searchExcerpt,
  withoutBom,
} from "./noteText.ts";

const SCAN_INTERVAL_MS = 1_500;
const FAILED_READ_RETRY_MS = 5 * 60_000;
/** Folded text kept in memory, in characters. Notes past it are read again by each search. */
const TEXT_BUDGET = 48_000_000;
/** How many notes the first read of a folder covers before the page hears about it. */
const FILL_BATCH = 500;
const SEARCH_WAIT = "8 seconds";
const BACKLINKS_WAIT = "1500 millis";

interface IndexedNote extends ScannedNote {
  readonly title: string;
  readonly targets: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<string>;
  /** Null when it is not kept in memory. */
  readonly text: string | null;
  readonly state: "waiting" | "read" | "unsupported" | "failed";
  readonly triedAt: number;
}

interface FolderIndex {
  readonly root: string;
  readonly notes: Map<string, IndexedNote>;
  folders: ReadonlyArray<string>;
  complete: boolean;
  scannedAt: number;
  textSize: number;
  filling: Deferred.Deferred<void> | null;
  children: Map<string, ReadonlyArray<SecondBrainListEntry>> | null;
  links: {
    readonly resolve: ReturnType<typeof makeLinkResolver>;
    readonly backlinks: ReadonlyMap<string, ReadonlyArray<string>>;
  } | null;
  graph: { readonly revision: string; readonly graph: SecondBrainGraph } | null;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

const childrenOf = (index: FolderIndex) => {
  if (index.children !== null) return index.children;
  const folders = new Map<string, SecondBrainListEntry[]>();
  const add = (path: string, entry: SecondBrainListEntry) => {
    const siblings = folders.get(parentOf(path));
    if (siblings === undefined) folders.set(parentOf(path), [entry]);
    else siblings.push(entry);
  };
  for (const path of index.folders) {
    add(path, { kind: "folder", path, name: path.slice(path.lastIndexOf("/") + 1) });
  }
  for (const { path, title } of index.notes.values()) add(path, { kind: "note", path, title });
  const label = (entry: SecondBrainListEntry) =>
    entry.kind === "folder" ? entry.name : entry.title;
  for (const entries of folders.values()) {
    entries.sort((left, right) =>
      left.kind === right.kind
        ? collator.compare(label(left), label(right)) || (left.path < right.path ? -1 : 1)
        : left.kind === "folder"
          ? -1
          : 1,
    );
  }
  index.children = folders;
  return folders;
};

const linksOf = (index: FolderIndex) => {
  if (index.links !== null) return index.links;
  const resolve = makeLinkResolver(index.notes.keys());
  const backlinks = new Map<string, string[]>();
  for (const note of index.notes.values()) {
    const linked = new Set(note.targets.map((target) => resolve(target, note.path)));
    linked.delete(null);
    linked.delete(note.path);
    for (const path of linked) {
      const sources = backlinks.get(path!);
      if (sources === undefined) backlinks.set(path!, [note.path]);
      else sources.push(note.path);
    }
  }
  index.links = { resolve, backlinks };
  return index.links;
};

const hasTag = (note: IndexedNote, parentKey: string) =>
  note.tags.some((tag) => isTagWithin(noteTagKey(tag), parentKey));

const byTitle = (left: IndexedNote, right: IndexedNote) =>
  collator.compare(left.title, right.title) || (left.path < right.path ? -1 : 1);

/** Forgets what is worked out from the notes, once they changed. */
const forget = (index: FolderIndex) => {
  index.children = null;
  index.links = null;
  index.graph = null;
};

/**
 * What the notes folder holds, kept in memory for lists, search and backlinks. The files are the
 * truth: each use looks for changed sizes and times first, and only those notes are read again.
 */
export const makeNoteIndex = Effect.fn("NoteIndex.make")(function* (options: {
  readonly read: Effect.Success<typeof makeReader>["text"];
  /** Runs when notes read in the background changed what a list or search shows. */
  readonly onFilled: Effect.Effect<void>;
}) {
  const scope = yield* Effect.scope;
  const scanning = yield* Semaphore.make(1);
  let current: FolderIndex | null = null;

  const readInto = Effect.fn("NoteIndex.readNote")(function* (
    index: FolderIndex,
    note: IndexedNote,
  ) {
    const outcome = yield* options.read(NodePath.join(index.root, note.path), note.path).pipe(
      Effect.map((text) => ({ state: "read" as const, text: withoutBom(text) })),
      Effect.catchTags({
        SecondBrainNoteUnsupportedError: () =>
          Effect.succeed({ state: "unsupported" as const, text: "" }),
        SecondBrainOperationError: () => Effect.succeed({ state: "failed" as const, text: "" }),
      }),
    );
    const triedAt = yield* Clock.currentTimeMillis;
    // A newer scan replaced or dropped the note while it was read.
    if (index.notes.get(note.path) !== note) return false;
    const folded = foldSearchText(outcome.text);
    const kept = outcome.state === "read" && index.textSize + folded.length <= TEXT_BUDGET;
    if (kept) index.textSize += folded.length;
    index.notes.set(note.path, {
      ...note,
      ...outcome,
      triedAt,
      title: outcome.state === "read" ? noteTitle(note.path, outcome.text) : fileTitle(note.path),
      targets: noteLinkTargets(outcome.text),
      tags: noteTags(outcome.text),
      text: kept ? folded : null,
    });
    return note.state !== "failed" || outcome.state !== "failed";
  });

  const fill = Effect.fn("NoteIndex.fill")(function* (
    index: FolderIndex,
    waiting: ReadonlyArray<IndexedNote>,
  ) {
    for (let start = 0; start < waiting.length && current === index; start += FILL_BATCH) {
      const changed = yield* Effect.forEach(
        waiting.slice(start, start + FILL_BATCH),
        (note) => readInto(index, note),
        { concurrency: 2 },
      );
      if (!changed.includes(true)) continue;
      forget(index);
      yield* options.onFilled;
    }
  });

  const refresh = Effect.fn("NoteIndex.refresh")(function* (root: string) {
    const now = yield* Clock.currentTimeMillis;
    const known = current?.root === root ? current : null;
    if (known !== null && now - known.scannedAt < SCAN_INTERVAL_MS) return known;
    const scan = yield* scanNotes(root);
    const index: FolderIndex = known ?? {
      root,
      notes: new Map(),
      folders: [],
      complete: true,
      scannedAt: 0,
      textSize: 0,
      filling: null,
      children: null,
      links: null,
      graph: null,
    };
    const seen = new Set<string>();
    let changed = known === null || scan.folders.join("\n") !== index.folders.join("\n");
    for (const note of scan.notes) {
      seen.add(note.path);
      const before = index.notes.get(note.path);
      if (
        before?.size === note.size &&
        before.mtimeMs === note.mtimeMs &&
        !(before.state === "failed" && now - before.triedAt > FAILED_READ_RETRY_MS)
      ) {
        continue;
      }
      changed = true;
      index.textSize -= before?.text?.length ?? 0;
      index.notes.set(note.path, {
        ...note,
        title: before?.title ?? fileTitle(note.path),
        targets: before?.targets ?? [],
        tags: before?.tags ?? [],
        text: null,
        state: "waiting",
        triedAt: 0,
      });
    }
    for (const [path, note] of index.notes) {
      if (seen.has(path)) continue;
      changed = true;
      index.textSize -= note.text?.length ?? 0;
      index.notes.delete(path);
    }
    index.folders = scan.folders;
    index.complete = scan.complete;
    // The scan's end, so a folder that takes long to list is not listed back to back.
    index.scannedAt = yield* Clock.currentTimeMillis;
    if (changed) forget(index);
    current = index;
    if (index.filling === null) {
      const waiting = [...index.notes.values()].filter((note) => note.state === "waiting");
      if (waiting.length > 0) {
        const filling = yield* Deferred.make<void>();
        index.filling = filling;
        yield* fill(index, waiting).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              index.filling = null;
              return Deferred.succeed(filling, undefined);
            }),
          ),
          Effect.forkIn(scope),
        );
      }
    }
    return index;
  });
  const indexOf = (root: string) => scanning.withPermit(Effect.uninterruptible(refresh(root)));

  /** The index once every note was read, or as far as it got in `duration`. */
  const filledIndex = Effect.fn("NoteIndex.filled")(function* (
    root: string,
    duration: "8 seconds" | "1500 millis",
  ) {
    const wait = Effect.gen(function* () {
      let index = yield* indexOf(root);
      while (index.filling !== null) {
        yield* Deferred.await(index.filling);
        // Notes that changed during the fill are still waiting.
        index = yield* indexOf(root);
      }
      return index;
    });
    const waited = yield* Effect.timeoutOption(wait, duration);
    return Option.isSome(waited) ? waited.value : yield* indexOf(root);
  });

  const isPartial = (index: FolderIndex) =>
    !index.complete ||
    [...index.notes.values()].some((note) => note.state === "waiting" || note.state === "failed");

  return {
    /** Makes the next use look at the folder again, after a write of our own. */
    invalidate: (path?: string) => {
      if (current === null) return;
      current.scannedAt = Number.NEGATIVE_INFINITY;
      const note = path === undefined ? undefined : current.notes.get(path);
      // Two writes can leave the same size and time.
      if (note !== undefined) current.notes.set(note.path, { ...note, mtimeMs: -1 });
    },

    list: Effect.fn("NoteIndex.list")(function* (root: string, folder: string) {
      return childrenOf(yield* indexOf(root)).get(folder) ?? [];
    }),

    tagged: Effect.fn("NoteIndex.tagged")(function* (root: string, tag: string) {
      const key = noteTagKey(tag);
      return [...(yield* filledIndex(root, SEARCH_WAIT)).notes.values()]
        .filter((note) => hasTag(note, key))
        .sort(byTitle)
        .map(({ path, title }): SecondBrainListEntry => ({ kind: "note", path, title }));
    }),

    tags: Effect.fn("NoteIndex.tags")(function* (root: string) {
      const index = yield* filledIndex(root, SEARCH_WAIT);
      const names = new Map<string, string>();
      for (const note of index.notes.values()) {
        for (const tag of note.tags) {
          if (!names.has(noteTagKey(tag))) names.set(noteTagKey(tag), tag);
        }
      }
      const counts = new Map<string, number>();
      for (const note of index.notes.values()) {
        const keys = new Set<string>();
        for (const tag of note.tags) {
          for (let key = noteTagKey(tag); key !== ""; key = parentOf(key)) keys.add(key);
        }
        for (const key of keys) {
          if (names.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
      return {
        tags: [...counts]
          .map(([key, count]) => ({ name: names.get(key)!, count }))
          .sort(
            (left, right) => right.count - left.count || collator.compare(left.name, right.name),
          )
          .slice(0, SECOND_BRAIN_TAG_LIMIT),
        partial: isPartial(index),
      } satisfies SecondBrainTagsResult;
    }),

    graph: Effect.fn("NoteIndex.graph")(function* (root: string) {
      const index = yield* filledIndex(root, SEARCH_WAIT);
      if (index.graph !== null) return index.graph;
      const graph = buildNoteGraph(index.notes.values(), linksOf(index).resolve, isPartial(index));
      return (index.graph = { revision: graphRevision(graph), graph });
    }),

    /** Renames links after a note moved, with the notes that hold some. */
    relinking: Effect.fn("NoteIndex.relinking")(function* (root: string, from: string, to: string) {
      const index = yield* filledIndex(root, SEARCH_WAIT);
      const relinker = makeRelinker(index.notes.keys(), from, to);
      return {
        rewrite: relinker.rewrite,
        holds: (path: string) => index.notes.has(path),
        notes: [...index.notes.values()]
          .filter((note) =>
            note.targets.some((target) => relinker.retarget(note.path, target) !== null),
          )
          .sort(byTitle)
          .map(({ path, title }): SecondBrainNoteRef => ({ path, title })),
        partial: isPartial(index),
      };
    }),

    links: Effect.fn("NoteIndex.links")(function* (root: string, path: string, contents: string) {
      const index = yield* filledIndex(root, BACKLINKS_WAIT);
      const { resolve, backlinks } = linksOf(index);
      const sources = backlinks.get(path) ?? [];
      return {
        links: noteLinkTargets(contents).map((target) => ({ target, path: resolve(target, path) })),
        backlinks: sources
          .slice(0, SECOND_BRAIN_BACKLINK_LIMIT)
          .map((source): SecondBrainNoteRef => ({
            path: source,
            title: index.notes.get(source)?.title ?? fileTitle(source),
          })),
        backlinkCount: sources.length,
        backlinksPartial: isPartial(index),
      };
    }),

    search: Effect.fn("NoteIndex.search")(function* (root: string, query: string, tag?: string) {
      const terms = [...new Set(foldSearchText(query).split(/\s+/).filter(Boolean))];
      if (terms.length === 0) return { matches: [], truncated: false, partial: false };
      const index = yield* filledIndex(root, SEARCH_WAIT);
      let partial = isPartial(index);
      const named: IndexedNote[] = [];
      const inText: IndexedNote[] = [];
      const unread: IndexedNote[] = [];
      const tagKey = tag === undefined ? null : noteTagKey(tag);
      for (const note of index.notes.values()) {
        if (tagKey !== null && !hasTag(note, tagKey)) continue;
        const name = foldSearchText(`${note.title}\n${note.path.replace(/\.md$/i, "")}`);
        const rest = terms.filter((term) => !name.includes(term));
        if (rest.length === 0) named.push(note);
        else if (note.text === null) {
          if (note.state === "read") unread.push(note);
        } else if (rest.every((term) => note.text!.includes(term))) inText.push(note);
      }
      const readText = (note: IndexedNote) =>
        options.read(NodePath.join(root, note.path), note.path).pipe(Effect.option);
      if (unread.length > 0 && named.length + inText.length <= SECOND_BRAIN_SEARCH_LIMIT) {
        const searched = yield* Effect.forEach(
          unread,
          (note) =>
            readText(note).pipe(
              Effect.map((text) => {
                if (Option.isNone(text)) partial = true;
                else {
                  const folded = foldSearchText(`${note.title}\n${note.path}\n${text.value}`);
                  if (terms.every((term) => folded.includes(term))) inText.push(note);
                }
              }),
            ),
          { concurrency: 2, discard: true },
        ).pipe(Effect.timeoutOption(SEARCH_WAIT));
        if (Option.isNone(searched)) partial = true;
      } else if (unread.length > 0) partial = true;

      const found = [...named.sort(byTitle), ...inText.sort(byTitle)];
      const matches = found
        .slice(0, SECOND_BRAIN_SEARCH_LIMIT)
        .map(({ path, title }) => ({ path, title }));
      const excerpts = new Map<string, string>();
      // An excerpt that does not arrive in time is left out; the match itself stands.
      yield* Effect.forEach(
        found.slice(0, SECOND_BRAIN_SEARCH_LIMIT),
        (note) =>
          note.size > SECOND_BRAIN_NOTE_MAX_BYTES
            ? Effect.void
            : readText(note).pipe(
                Effect.map((text) => {
                  const excerpt = Option.isSome(text)
                    ? searchExcerpt(text.value, terms, foldSearchText)
                    : undefined;
                  if (excerpt !== undefined) excerpts.set(note.path, excerpt);
                }),
              ),
        { concurrency: 2, discard: true },
      ).pipe(Effect.timeoutOption("2 seconds"));
      return {
        matches: matches.map((match) => {
          const excerpt = excerpts.get(match.path);
          return excerpt === undefined ? match : { ...match, excerpt };
        }),
        truncated: found.length > SECOND_BRAIN_SEARCH_LIMIT,
        partial,
      } satisfies SecondBrainSearchResult;
    }),
  };
});
