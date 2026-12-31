import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MAESTRO_PREFERENCES } from "@t3tools/contracts/maestro";
import type { ProjectRulesQuestionId } from "@t3tools/contracts/projectRules";
import { TeammateId } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  boot,
  homeProjectId,
  LIA,
  modelSelection,
  projectId,
  run,
  setup,
} from "../../testkit/TeammateHarness.ts";
import { PROJECT_RULES_BLOCK_MAX_BYTES } from "./projectRulesInstructions.ts";

type Server = Effect.Success<ReturnType<typeof boot>>;

const ASK = {
  kind: "principles",
  question: "Fast or thorough?",
  options: ["Fast", "Thorough"],
} as const;

const failure = <A, E extends object>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.flip(effect), (error) => ("reason" in error ? error.reason : error));

const say = (server: Server, threadId: ThreadId, id: string) =>
  server.threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`say:${id}`),
    threadId,
    messageId: MessageId.make(id),
    text: "Go",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });

const stored = (server: Server, id: ProjectRulesQuestionId) =>
  Effect.map(server.rulesStore.read, ({ questions }) => questions.find((one) => one.id === id)!);

const untilStored = (
  server: Server,
  id: ProjectRulesQuestionId,
  test: (question: Effect.Success<ReturnType<typeof stored>>) => boolean,
) =>
  server.rulesStore.changes.pipe(
    Stream.map(({ data }) => data.questions.find((one) => one.id === id)),
    Stream.filter((question) => question !== undefined && test(question)),
    Stream.runHead,
    Effect.map((found) => Option.getOrThrow(found)!),
  );

/** With a Maestro and a job of its plan that Lia works on. */
const withMaestro = Effect.gen(function* () {
  const made = yield* setup;
  const { world, server, lia } = made;
  yield* server.projects.create({
    commandId: CommandId.make("create-home"),
    projectId: homeProjectId,
    title: "Home",
    workspaceRoot: `${world.baseDir}/home`,
    createWorkspaceRootIfMissing: true,
  });
  const { teammate } = yield* server.maestro.save({
    id: TeammateId.make("maestro"),
    name: "Maestro",
    job: "Splits work",
    face: "smile",
    color: "blue",
    modelSelection,
    runtimeMode: "full-access",
    preferences: DEFAULT_MAESTRO_PREFERENCES,
    leads: [],
  });
  const maestro = teammate.mainThreadId;
  return {
    ...made,
    maestro,
    startJob: Effect.gen(function* () {
      yield* say(server, maestro, "first");
      const plan = yield* server.maestro.propose(maestro, {
        jobs: [{ id: "a", title: "A", projectId, teammateId: LIA, instruction: "Do a", after: [] }],
      });
      yield* server.until(({ runs }) => runs.at(-1)?.runId != null);
      assert.lengthOf(yield* server.messages(lia), 1);
      return plan;
    }),
  };
});

it.live(
  "holds a job for a question, gives it the answer once and suggests the answer as a rule",
  () =>
    run(
      Effect.gen(function* () {
        const { server, lia, startJob } = yield* withMaestro;
        yield* startJob;
        const { id } = yield* server.rules.ask(lia, ASK);
        assert.strictEqual(yield* failure(server.rules.ask(lia, ASK)), "not-allowed");
        const paused = yield* server.untilStatus("needs-decision");
        assert.strictEqual(paused.decision?.questionId, id);
        yield* server.end(paused.runs[0]!.runId, "I asked");

        const answer = { id, answer: "Thorough", makeRule: true };
        const [first, second] = yield* Effect.all(
          [server.rules.answer(answer), server.rules.answer({ ...answer, answer: "Fast" })],
          { concurrency: "unbounded" },
        );
        assert.strictEqual(first.question.answer, second.question.answer);
        const texts = yield* server.messages(lia);
        assert.lengthOf(
          texts.filter((text) => text.includes("Fast or thorough?")),
          1,
        );

        const { suggestions } = yield* server.brain.suggestions;
        assert.lengthOf(suggestions, 1);
        assert.strictEqual(suggestions[0]!.path, "Regras/App/principios.md");
        assert.deepStrictEqual(first.question.rule, {
          status: "suggested",
          suggestionId: suggestions[0]!.id,
        });
        // Not a rule yet: the next turn is still told there is none.
        assert.include(yield* server.rulesText.instructionsFor(projectId), "no rules");
        yield* server.brain.approve({ id: suggestions[0]!.id, revision: null });
        const told = yield* server.rulesText.instructionsFor(projectId);
        assert.include(told, `**Fast or thorough?** ${first.question.answer}`);
      }),
    ),
);

it.live(
  "answers in a plain conversation as the server, also when it went down before sending",
  () =>
    run(
      Effect.gen(function* () {
        const { world, server, lia } = yield* setup;
        yield* say(server, lia, "hello");
        const { id } = yield* server.rules.ask(lia, { ...ASK, kind: "goals" });
        yield* server.rules.answer({ id, answer: "Fast", makeRule: false });
        const { messages } = yield* server.threads.getThreadRecords(lia, ["messages"]);
        const sent = messages.find(({ text }) => text.includes("Answer: Fast"))!;
        assert.strictEqual(sent.createdBy, "agent");
        assert.strictEqual(sent.creationSource, "server");
        assert.isNull((yield* stored(server, id)).rule);

        // The server stops between saving the send and noting that it is done.
        yield* server.rulesStore.modify((data) =>
          Effect.succeed([
            undefined,
            {
              ...data,
              questions: data.questions.map((question) => ({
                ...question,
                outgoing: { text: sent.text, attempt: 0 },
              })),
            },
          ] as const),
        );
        yield* server.crash;
        const next = yield* boot(world);
        yield* untilStored(next, id, ({ outgoing }) => outgoing === null);
        const texts = yield* next.messages(lia);
        assert.lengthOf(
          texts.filter((text) => text.includes("Answer: Fast")),
          1,
        );
      }),
    ),
);

it.live("ends a question whose job was stopped, and takes no answer for it", () =>
  run(
    Effect.gen(function* () {
      const { server, lia, startJob } = yield* withMaestro;
      yield* startJob;
      const { id } = yield* server.rules.ask(lia, ASK);
      yield* server.requests.stop((yield* server.store.list)[0]!.id);
      yield* untilStored(server, id, ({ status }) => status === "gone");
      assert.strictEqual(
        yield* failure(server.rules.answer({ id, answer: "Fast", makeRule: true })),
        "not-allowed",
      );
      assert.lengthOf((yield* server.brain.suggestions).suggestions, 0);
    }),
  ),
);

it.live("takes the asker and its project from the thread, and an interview only once", () =>
  run(
    Effect.gen(function* () {
      const { server, lia, origin, maestro } = yield* withMaestro;
      const other = ProjectId.make("other");
      assert.strictEqual(yield* failure(server.rules.ask(origin, ASK)), "not-allowed");
      assert.strictEqual(
        yield* failure(server.rules.ask(lia, { ...ASK, projectId: other })),
        "not-allowed",
      );
      const start = { projectId, requestId: "interview", text: "Interview me" };
      assert.strictEqual(yield* failure(server.rules.ask(maestro, ASK)), "not-allowed");
      const asked = yield* server.rules.ask(maestro, { ...ASK, projectId });
      assert.strictEqual(asked.projectTitle, "App");

      yield* server.rules.startInterview(start);
      yield* server.rules.startInterview(start);
      assert.lengthOf(
        (yield* server.messages(maestro)).filter((text) => text === "Interview me"),
        1,
      );

      // A refusal is repeated for its id, so the client asks again with another one.
      const refused = { ...start, requestId: "refused" };
      yield* server.threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("project-rules:interview:refused"),
        threadId: lia,
        messageId: MessageId.make("takes-the-command-id"),
        text: "Other",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      assert.strictEqual(yield* failure(server.rules.startInterview(refused)), "work");
      assert.strictEqual(yield* failure(server.rules.startInterview(refused)), "work");
      yield* server.rules.startInterview({ ...start, requestId: "again" });
      assert.lengthOf(
        (yield* server.messages(maestro)).filter((text) => text === "Interview me"),
        2,
      );
    }),
  ),
);

it.live("keeps long rules within a context entry, and asks before it takes over a folder", () =>
  run(
    Effect.gen(function* () {
      const { server, lia } = yield* setup;
      const write = (name: string) =>
        server.brain.create({
          path: `Regras/App/${name}.md`,
          contents: `# ${name}\n\n${"- Ação não é exceção.\n".repeat(110)}`,
        });
      yield* write("principios");
      const suggestion = {
        kind: "goals",
        contents: "# Metas\n",
        reason: "You asked",
        source: { kind: "user" },
        threadTitle: "Lia",
      } as const;
      assert.strictEqual(yield* failure(server.rules.suggest(lia, suggestion)), "folder");
      assert.include(yield* server.rulesText.instructionsFor(projectId), "no rules");
      assert.deepStrictEqual((yield* server.rulesText.stateOf(projectId))?.folderChoices, [
        "Regras/App",
      ]);
      yield* server.rulesText.setFolder({ projectId, folder: "Regras/App" });
      const { path } = yield* server.rules.suggest(lia, suggestion);
      assert.strictEqual(path, "Regras/App/metas.md");

      yield* write("pesquisa");
      const told = yield* server.rulesText.instructionsFor(projectId);
      assert.isAtMost(Buffer.byteLength(told), PROJECT_RULES_BLOCK_MAX_BYTES);
      assert.include(told, "principios.md");
      assert.isAtMost(
        Buffer.byteLength(yield* server.rulesText.maestroInstructions),
        PROJECT_RULES_BLOCK_MAX_BYTES,
      );
    }),
  ),
);

it.live("takes a renamed folder again when the user picks it, and never leaves rules behind", () =>
  run(
    Effect.gen(function* () {
      const { server } = yield* setup;
      const write = (folder: string) =>
        server.brain.create({ path: `Regras/${folder}/metas.md`, contents: `# From ${folder}\n` });
      const { folder } = yield* server.rulesText.setFolder({ projectId, folder: null });
      assert.strictEqual(folder, "Regras/App");
      const { revision } = yield* write("App");
      yield* write("Outro");
      const pick = { projectId, folder: "Regras/Outro" };
      assert.deepStrictEqual((yield* server.rulesText.stateOf(projectId))?.folderChoices, []);
      assert.strictEqual(yield* failure(server.rulesText.setFolder(pick)), "not-found");

      yield* server.brain.rename({
        path: "Regras/App/metas.md",
        newPath: "Regras/Aplicativo/metas.md",
        revision,
      });
      const gone = yield* server.rulesText.stateOf(projectId);
      assert.strictEqual(gone?.folder, "Regras/App");
      assert.deepStrictEqual(gone?.folderChoices, ["Regras/Aplicativo", "Regras/Outro"]);
      assert.include(yield* server.rulesText.instructionsFor(projectId), "no rules");

      yield* server.rulesText.setFolder({ projectId, folder: "Regras/Aplicativo" });
      assert.include(yield* server.rulesText.instructionsFor(projectId), "From App");
      assert.deepStrictEqual((yield* server.rulesText.stateOf(projectId))?.folderChoices, []);
    }),
  ),
);
