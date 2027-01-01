import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_RULE_FILES,
  PROJECT_RULE_KINDS,
  PROJECT_RULE_TITLES,
  PROJECT_RULES_ROOT,
  type ProjectRuleDraft,
  type ProjectRuleKind,
  ProjectRulesError,
  type ProjectRulesQuestion,
  type ProjectRulesSetFolderInput,
  type ProjectRulesSetFolderResult,
  type ProjectRulesState,
} from "@t3tools/contracts/projectRules";
import type {
  SecondBrainError,
  SecondBrainSuggestion,
  SecondBrainSuggestionSource,
} from "@t3tools/contracts/secondBrain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { nameKey } from "../secondBrain/notePaths.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import { composeMemory, memoryNote } from "../teammates/composeMemory.ts";
import { noteFolderName } from "../teammates/memoryFolder.ts";
import {
  maestroProjectRulesInstructions,
  PROJECT_RULES_NOTES_MAX_BYTES,
  PROJECT_RULES_UNAVAILABLE,
  projectRulesInstructions,
} from "./projectRulesInstructions.ts";
import * as ProjectRulesStore from "./ProjectRulesStore.ts";

// A turn waits for this, and a sync client can hold a file for much longer.
const READ_TIMEOUT = "3 seconds";
/** Other notes in the folder are the user's own and are not given to agents. */
const FOLDER_NOTE_LIMIT = 100;
const ALL_PROJECTS = "";

export interface ProjectRuleSuggestInput {
  readonly projectId: ProjectId;
  readonly kind: ProjectRuleKind;
  /** The whole note. */
  readonly contents: string;
  /** The revision the agent read, for a note that exists. */
  readonly revision?: string | undefined;
  readonly reason: string;
  readonly source: SecondBrainSuggestionSource;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}

const fileKey = (path: string) => nameKey(path.slice(path.lastIndexOf("/") + 1));

const onOneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** A note with one more line. Without a note yet, it begins with its title. */
export const withRule = (contents: string | null, title: string, line: string) => {
  const before = (contents ?? `# ${title}\n`).trimEnd();
  // A list goes on without a gap. After anything else, Markdown needs one.
  const gap = /(?:^|\n)[-*] [^\n]*$/.test(before) ? "\n" : "\n\n";
  return `${before}${gap}${line}\n`;
};

export interface PrinciplesNote {
  /** Null while the project has no such note. */
  readonly path: string | null;
  readonly contents: string | null;
  readonly revision: string | null;
  /** What a new note is headed with. */
  readonly title: string;
}

const failed = (reason: ProjectRulesError["reason"], message: string, cause?: unknown) =>
  new ProjectRulesError({ reason, message, ...(cause === undefined ? {} : { cause }) });

/**
 * A project's three notes of rules, kept in the Second Brain. Agents only reach `suggest`, and name
 * a kind of rule, never a path. Nothing they propose is a rule before the user approves it.
 */
export class ProjectRules extends Context.Service<
  ProjectRules,
  {
    /** Null while the notes folder cannot be read. */
    readonly stateOf: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectRulesState | null, ProjectRulesError>;
    /** For people only: settles which folder holds the project's rules. */
    readonly setFolder: (
      input: ProjectRulesSetFolderInput,
    ) => Effect.Effect<ProjectRulesSetFolderResult, ProjectRulesError>;
    readonly suggest: (
      input: ProjectRuleSuggestInput,
    ) => Effect.Effect<SecondBrainSuggestion, ProjectRulesError | SecondBrainError>;
    /** Suggests the user's own answer as one more line of a note. Never fails. */
    readonly suggestAnswer: (question: ProjectRulesQuestion) => Effect.Effect<ProjectRuleDraft>;
    /** The rules block of a turn. Never fails: an agent works without the rules too. */
    readonly instructionsFor: (projectId: ProjectId) => Effect.Effect<string>;
    readonly maestroInstructions: Effect.Effect<string>;
    readonly principles: (projectId: ProjectId) => Effect.Effect<PrinciplesNote, ProjectRulesError>;
    /**
     * The rules block as it would be with other principles, whole. Null when they are too long for
     * that. It fails where `instructionsFor` falls back, so nobody takes it for the real one.
     */
    readonly instructionsWith: (
      projectId: ProjectId,
      principles: string | null,
    ) => Effect.Effect<string | null, ProjectRulesError>;
    /** For people only. Writes the note if it is still the one with `revision`. */
    readonly writePrinciples: (input: {
      readonly projectId: ProjectId;
      readonly contents: string;
      readonly revision: string | null;
    }) => Effect.Effect<void, ProjectRulesError | SecondBrainError>;
  }
>()("t3/projectRules/ProjectRules") {}

const make = Effect.gen(function* () {
  const store = yield* ProjectRulesStore.ProjectRulesStore;
  const brain = yield* SecondBrain.SecondBrain;
  const projects = yield* ProjectStore.ProjectStoreV2;
  /** The last block that could be composed, for a turn that starts while the notes cannot be read. */
  const lastInstructions = new Map<string, string>();

  const titleOf = Effect.fn("ProjectRules.titleOf")(function* (projectId: ProjectId) {
    const shell = yield* projects
      .getShell(projectId)
      .pipe(Effect.mapError((cause) => failed("work", "Could not read the project.", cause)));
    if (Option.isNone(shell)) return yield* failed("not-found", "This project no longer exists.");
    return shell.value.title;
  });

  const headingOf = (projectId: ProjectId, kind: ProjectRuleKind) =>
    Effect.map(titleOf(projectId), (title) => `${PROJECT_RULE_TITLES[kind]}: ${onOneLine(title)}`);

  const readFolder = (folder: string) => brain.readFolder(folder, FOLDER_NOTE_LIMIT);

  const holdsNotes = Effect.fn("ProjectRules.holdsNotes")(function* (folder: string) {
    const { notes, partial } = yield* readFolder(folder);
    if (notes.length > 0 || partial) return true;
    const { suggestions } = yield* brain.suggestions;
    return suggestions.some(({ path }) => nameKey(path).startsWith(`${nameKey(folder)}/`));
  });

  /**
   * Where the rules of a project without a folder would go: the first folder of its name that is
   * free, and the one before it that holds notes no project here claims.
   */
  const candidates = Effect.fn("ProjectRules.candidates")(function* (projectId: ProjectId) {
    const { folders } = yield* store.read;
    const taken = new Set(folders.map(({ folder }) => nameKey(folder)));
    const base = `${PROJECT_RULES_ROOT}/${noteFolderName(yield* titleOf(projectId), "Projeto")}`;
    let existing: string | null = null;
    for (let count = 1; ; count += 1) {
      const folder = count === 1 ? base : `${base} ${count}`;
      if (taken.has(nameKey(folder))) continue;
      if (!(yield* holdsNotes(folder))) return { existing, free: folder };
      existing ??= folder;
    }
  });

  const boundFolder = (projectId: ProjectId) =>
    Effect.map(
      store.read,
      ({ folders }) => folders.find((entry) => entry.projectId === projectId)?.folder ?? null,
    );

  const rulesIn = Effect.fn("ProjectRules.rulesIn")(function* (folder: string) {
    const { state, notes } = yield* readFolder(folder);
    const byFile = new Map(notes.map((note) => [fileKey(note.path), note]));
    return {
      state,
      rules: PROJECT_RULE_KINDS.flatMap((kind) => {
        const note = byFile.get(PROJECT_RULE_FILES[kind]);
        return note === undefined ? [] : [{ kind, note }];
      }),
    };
  });

  /** The folders of rules no project here uses, where a renamed one is found again. */
  const unusedFolders = Effect.fn("ProjectRules.unusedFolders")(function* () {
    const { folders } = yield* store.read;
    const taken = new Set(folders.map(({ folder }) => nameKey(folder)));
    const { entries } = yield* brain.list({ folder: PROJECT_RULES_ROOT, offset: 0 });
    const free = entries.flatMap(({ kind, path }) =>
      kind === "folder" && !taken.has(nameKey(path)) ? [path] : [],
    );
    return yield* Effect.filter(
      free,
      (folder) => Effect.map(rulesIn(folder), ({ rules }) => rules.length > 0),
      { concurrency: 4 },
    );
  });

  /** Without a `choice`, fails where the user has to make one. */
  const settleFolder = Effect.fn("ProjectRules.settleFolder")(function* (
    projectId: ProjectId,
    choice: { readonly folder: string | null } | null,
  ) {
    const bound = yield* boundFolder(projectId);
    const chosen = choice?.folder ?? null;
    if (bound !== null && chosen === null) return bound;
    const { choices, free } = yield* (
      bound === null
        ? Effect.map(candidates(projectId), ({ existing, free }) => ({
            choices: existing === null ? [] : [existing],
            free,
          }))
        : Effect.gen(function* () {
            const { state, rules } = yield* rulesIn(bound);
            // Rules that are in place are never left behind by a late click.
            const isGone = state === "ready" && rules.length === 0;
            return { choices: isGone ? yield* unusedFolders() : [], free: bound };
          })
    ).pipe(
      Effect.mapError((cause) =>
        cause._tag === "ProjectRulesError"
          ? cause
          : failed("folder", "The notes folder cannot be read.", cause),
      ),
    );
    if (choice === null && choices.length > 0) {
      return yield* failed(
        "folder",
        `The notes already hold a folder "${choices[0]}". The user has to say, under the project's rules, whether it is this project's.`,
      );
    }
    if (chosen !== null && !choices.includes(chosen)) {
      return yield* failed("not-found", "There is no such folder any more.");
    }
    const wanted = chosen ?? free;
    return yield* store.modify((data) => {
      const own = data.folders.find((entry) => entry.projectId === projectId);
      if (own !== undefined && own.folder !== bound) {
        return Effect.succeed([own.folder, data] as const);
      }
      const others = data.folders.filter((entry) => entry !== own);
      return others.some(({ folder }) => nameKey(folder) === nameKey(wanted))
        ? Effect.fail(failed("folder", "Another project just took this folder. Try again."))
        : Effect.succeed([
            wanted,
            { ...data, folders: [...others, { projectId, folder: wanted }] },
          ] as const);
    });
  });

  const stateOf: ProjectRules["Service"]["stateOf"] = Effect.fn("ProjectRules.stateOf")(
    function* (projectId) {
      const folder = yield* boundFolder(projectId);
      return yield* Effect.gen(function* () {
        const { state } = yield* brain.status;
        if (folder === null) {
          const usable = state === "ready" || state === "not-created";
          const existing = usable ? (yield* candidates(projectId)).existing : null;
          return {
            projectId,
            folder,
            folderChoices: existing === null ? [] : [existing],
            folderState: state,
            notes: PROJECT_RULE_KINDS.map((kind) => ({
              kind,
              path: null,
              updatedAt: null,
              suggestionId: null,
            })),
          };
        }
        const { rules } = yield* rulesIn(folder);
        const suggestions =
          state === "ready" || state === "not-created"
            ? (yield* brain.suggestions).suggestions
            : [];
        return {
          projectId,
          folder,
          folderChoices: state === "ready" && rules.length === 0 ? yield* unusedFolders() : [],
          folderState: state,
          notes: PROJECT_RULE_KINDS.map((kind) => {
            const source = rules.find((rule) => rule.kind === kind)?.note;
            const path = source?.path ?? `${folder}/${PROJECT_RULE_FILES[kind]}`;
            const note = source === undefined ? undefined : memoryNote(source);
            return {
              kind,
              path,
              updatedAt: note?.updatedAt ?? null,
              ...(note?.excluded === undefined ? {} : { excluded: note.excluded }),
              suggestionId:
                suggestions.find((waiting) => nameKey(waiting.path) === nameKey(path))?.id ?? null,
            };
          }),
        };
      }).pipe(
        Effect.catchIf(
          (cause) => cause._tag !== "ProjectRulesError",
          (cause) =>
            Effect.logWarning("Could not read a project's rules.", { cause }).pipe(Effect.as(null)),
        ),
      );
    },
  );

  const setFolder: ProjectRules["Service"]["setFolder"] = Effect.fn("ProjectRules.setFolder")(
    function* ({ projectId, folder }) {
      return { folder: yield* settleFolder(projectId, { folder }) };
    },
  );

  const isWaiting = Effect.fn("ProjectRules.isWaiting")(function* (path: string) {
    const { suggestions } = yield* brain.suggestions;
    return suggestions.some((waiting) => nameKey(waiting.path) === nameKey(path));
  });

  const suggest: ProjectRules["Service"]["suggest"] = Effect.fn("ProjectRules.suggest")(function* ({
    projectId,
    kind,
    ...input
  }) {
    if (input.contents.trim() === "") {
      return yield* failed("not-allowed", "Give the note's whole text in `contents`.");
    }
    if (input.source.kind === "external" && !input.source.detail?.trim()) {
      return yield* failed(
        "not-allowed",
        "Say in `sourceDetail` where you read it, such as the page's URL.",
      );
    }
    const folder = yield* settleFolder(projectId, null);
    const path = `${folder}/${PROJECT_RULE_FILES[kind]}`;
    if (yield* isWaiting(path)) {
      return yield* failed(
        "not-allowed",
        "A suggestion for this note is already waiting for the user. Do not send another one.",
      );
    }
    return yield* brain.suggest({ ...input, path });
  });

  const suggestAnswer: ProjectRules["Service"]["suggestAnswer"] = Effect.fn(
    "ProjectRules.suggestAnswer",
  )(
    function* (question) {
      const problem = (reason: "busy" | "folder" | "secret" | "failed"): ProjectRuleDraft => ({
        status: "failed",
        problem: reason,
      });
      const { kind, projectId } = question;
      const folder = yield* settleFolder(projectId, null).pipe(
        Effect.catchIf(
          ({ reason }) => reason === "folder",
          () => Effect.succeed(null),
        ),
      );
      if (folder === null) return problem("folder");
      const path = `${folder}/${PROJECT_RULE_FILES[kind]}`;
      if (yield* isWaiting(path)) return problem("busy");
      const current = (yield* rulesIn(folder)).rules.find((rule) => rule.kind === kind)?.note;
      if (current?.contents === null) return problem("failed");
      const line = `- **${onOneLine(question.question)}** ${onOneLine(question.answer ?? "")}`;
      return yield* brain
        .suggest({
          path: current?.path ?? path,
          contents: withRule(current?.contents ?? null, yield* headingOf(projectId, kind), line),
          ...(current === undefined ? {} : { revision: current.revision }),
          reason: onOneLine(question.question),
          source: { kind: "user" },
          threadId: question.threadId,
          threadTitle: question.person.name,
        })
        .pipe(
          Effect.map(({ id }): ProjectRuleDraft => ({ status: "suggested", suggestionId: id })),
          Effect.catchTags({
            SecondBrainSecretRefusedError: () => Effect.succeed(problem("secret")),
          }),
        );
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not suggest an answer as a rule.", { cause }).pipe(
        Effect.as<ProjectRuleDraft>({ status: "failed", problem: "failed" }),
      ),
    ),
  );

  /** Keeps to the last known text when the notes take too long or cannot be read. */
  const orLastKnown = <E>(key: string, compose: Effect.Effect<string | null, E>) =>
    compose.pipe(
      Effect.timeout(READ_TIMEOUT),
      Effect.map((text) => {
        if (text === null) {
          // The rules of a folder the user left must not come back from here.
          lastInstructions.delete(key);
          return PROJECT_RULES_UNAVAILABLE;
        }
        lastInstructions.set(key, text);
        return text;
      }),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read a project's rules for a turn.", { cause }).pipe(
          Effect.andThen(Effect.sync(() => lastInstructions.get(key) ?? PROJECT_RULES_UNAVAILABLE)),
        ),
      ),
    );

  const instructionsFor: ProjectRules["Service"]["instructionsFor"] = (projectId) =>
    orLastKnown(
      projectId,
      Effect.gen(function* () {
        const folder = yield* boundFolder(projectId);
        if (folder === null) return projectRulesInstructions({ mode: "full", notes: "" });
        const { state, rules } = yield* rulesIn(folder);
        if (state !== "ready" && state !== "not-created") return null;
        return projectRulesInstructions(
          composeMemory(
            rules.map(({ note }) => note),
            false,
            PROJECT_RULES_NOTES_MAX_BYTES,
          ),
        );
      }),
    ).pipe(Effect.withSpan("ProjectRules.instructionsFor"));

  const maestroInstructions = orLastKnown(
    ALL_PROJECTS,
    Effect.gen(function* () {
      const { folders } = yield* store.read;
      const listed = yield* Effect.forEach(
        folders,
        Effect.fnUntraced(function* ({ projectId, folder }) {
          const shell = yield* projects.getShell(projectId);
          if (Option.isNone(shell)) return [];
          const { rules } = yield* rulesIn(folder);
          const paths = rules.flatMap(({ note }) =>
            memoryNote(note).excluded === undefined ? [note.path] : [],
          );
          return paths.length === 0 ? [] : [{ projectId, title: shell.value.title, paths }];
        }),
        { concurrency: 4 },
      );
      return maestroProjectRulesInstructions(listed.flat());
    }),
  ).pipe(Effect.withSpan("ProjectRules.maestroInstructions"));

  /** The notes as they are on disk. Any doubt is a failure here. */
  const readRules = Effect.fn("ProjectRules.readRules")(function* (projectId: ProjectId) {
    const folder = yield* boundFolder(projectId);
    if (folder === null) return [];
    const { state, rules } = yield* rulesIn(folder).pipe(
      Effect.mapError((cause) => failed("folder", "The notes folder cannot be read.", cause)),
    );
    if (state !== "ready" && state !== "not-created") {
      return yield* failed("folder", "The notes folder cannot be read.");
    }
    if (rules.some(({ note }) => memoryNote(note).excluded !== undefined)) {
      return yield* failed(
        "folder",
        "A note of rules cannot be read, or looks like it holds a password or key.",
      );
    }
    return rules;
  });

  const principles: ProjectRules["Service"]["principles"] = Effect.fn("ProjectRules.principles")(
    function* (projectId) {
      const note = (yield* readRules(projectId)).find(({ kind }) => kind === "principles")?.note;
      return {
        path: note?.path ?? null,
        contents: note?.contents ?? null,
        revision: note?.revision ?? null,
        title: yield* headingOf(projectId, "principles"),
      };
    },
  );

  const instructionsWith: ProjectRules["Service"]["instructionsWith"] = Effect.fn(
    "ProjectRules.instructionsWith",
  )(function* (projectId, contents) {
    const rules = yield* readRules(projectId);
    const own = rules.find(({ kind }) => kind === "principles")?.note;
    const note = {
      path: own?.path ?? PROJECT_RULE_FILES.principles,
      contents: contents ?? "",
      revision: "",
      modifiedAt: 0,
    };
    if (memoryNote(note).excluded !== undefined) {
      return yield* failed("folder", "This text looks like it holds a password or key.");
    }
    const composed = composeMemory(
      [
        ...(contents === null ? [] : [note]),
        ...rules.flatMap((rule) => (rule.kind === "principles" ? [] : [rule.note])),
      ],
      false,
      PROJECT_RULES_NOTES_MAX_BYTES,
    );
    return composed.mode === "index" ? null : projectRulesInstructions(composed);
  });

  const writePrinciples: ProjectRules["Service"]["writePrinciples"] = Effect.fn(
    "ProjectRules.writePrinciples",
  )(function* ({ projectId, contents, revision }) {
    const folder = yield* settleFolder(projectId, null);
    const path =
      (yield* principles(projectId)).path ?? `${folder}/${PROJECT_RULE_FILES.principles}`;
    yield* revision === null
      ? brain.create({ path, contents })
      : brain.save({ path, contents, revision });
  });

  return ProjectRules.of({
    principles,
    instructionsWith,
    writePrinciples,
    stateOf,
    setFolder,
    suggest,
    suggestAnswer,
    instructionsFor,
    maestroInstructions,
  });
});

export const layer = Layer.effect(ProjectRules, make);
