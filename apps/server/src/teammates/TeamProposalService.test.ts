import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TeamProposal } from "@t3tools/contracts/teamProposal";
import { TeammateId } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  codeProjectId,
  MAESTRO,
  type Server,
  setupCode,
  TEAM,
} from "../../testkit/FactoryHarness.ts";
import { boot, run } from "../../testkit/TeammateHarness.ts";
import type { TeamChangeDraft } from "./TeamProposalService.ts";

const PROGRAMMER = TeammateId.make("programmer");
const REVIEWER = TeammateId.make("reviewer");
const reason = "The team needs it";

const changes: ReadonlyArray<TeamChangeDraft> = [
  { action: "remove", teammateId: TeammateId.make("programmer-2"), reason },
  { action: "edit", teammateId: REVIEWER, job: "Looks for lost data", reason },
  { action: "create", name: "Tester", job: "Tries it", role: "tester", lead: true, reason },
];
const all = (proposal: TeamProposal) => ({
  id: proposal.id,
  action: "apply" as const,
  itemIds: proposal.items.map(({ id }) => id),
  edits: [],
  confirmedRemovals: proposal.items.flatMap(({ id, kind }) => (kind === "remove" ? [id] : [])),
});
const teamOf = (server: Server) =>
  server.teammateStore.list.pipe(
    Effect.map((list) => list.filter(({ projectId }) => projectId === codeProjectId)),
  );
const propose = (server: Server, maestro: Parameters<Server["proposals"]["propose"]>[0]) =>
  server.proposals.propose(maestro, { projectId: codeProjectId, changes });

it.live("changes a team only with the person's yes, and removes no one unconfirmed", () =>
  run(
    Effect.gen(function* () {
      const { server, maestro } = yield* setupCode();
      const before = yield* teamOf(server);
      const refused = (draft: TeamChangeDraft, caller = maestro) =>
        server.proposals.propose(caller, { projectId: codeProjectId, changes: [draft] }).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
      const programmer = before.find(({ id }) => id === PROGRAMMER)!;
      assert.strictEqual(yield* refused(changes[1]!, programmer.mainThreadId), "not-allowed");
      assert.strictEqual(
        yield* refused({ action: "edit", teammateId: MAESTRO, name: "Boss", reason }),
        "invalid",
      );
      const taken = { action: "create", name: "P", job: "P", role: "programmer", reason } as const;
      assert.strictEqual(yield* refused(taken), "invalid");
      assert.strictEqual(
        yield* refused({
          ...taken,
          role: "docs",
          model: { instanceId: ProviderInstanceId.make("codex"), model: "no-such" },
        }),
        "invalid",
      );

      const proposal = yield* propose(server, maestro);
      assert.deepStrictEqual(yield* teamOf(server), before);
      const bare = yield* server.proposals
        .decide({ ...all(proposal), confirmedRemovals: [] })
        .pipe(Effect.flip);
      assert.strictEqual(bare.reason, "not-allowed");
      assert.deepStrictEqual(yield* teamOf(server), before);

      const removal = proposal.items.find(({ kind }) => kind === "remove")!;
      yield* server.proposals.decide({
        ...all(proposal),
        itemIds: proposal.items.flatMap(({ id }) => (id === removal.id ? [] : [id])),
      });
      const team = yield* teamOf(server);
      assert.lengthOf(team, 5);
      assert.include(
        team.find(({ id }) => id === REVIEWER),
        { job: "Looks for lost data" },
      );
      assert.include(
        team.find(({ role }) => role === "tester"),
        { name: "Tester", leads: true },
      );
      const saved = (yield* server.proposalStore.read).proposals[0]!;
      assert.strictEqual(saved.status, "applied");
      assert.strictEqual(saved.items.find(({ id }) => id === removal.id)!.outcome, "dropped");
      const { notices, outgoing } = yield* server.maestroStore.read;
      const told = outgoing?.text ?? notices.map(({ text }) => text).join("\n");
      assert.include(told, "remove Zuleica: left out by the user");
      assert.include(told, "create Tester: done");
    }),
  ),
);

it.live("applies nothing of a proposal once someone in it changed", () =>
  run(
    Effect.gen(function* () {
      const { server, maestro } = yield* setupCode();
      const proposal = yield* propose(server, maestro);
      const { teamThreadIds: _threads, ...reviewer } = (yield* teamOf(server)).find(
        ({ id }) => id === REVIEWER,
      )!;
      yield* server.teammates.save({
        id: reviewer.id,
        expectedUpdatedAt: reviewer.updatedAt,
        name: reviewer.name,
        job: "The person's own words",
        face: reviewer.face,
        color: reviewer.color,
        hidden: reviewer.hidden,
        projectId: reviewer.projectId,
        modelSelection: reviewer.modelSelection,
        runtimeMode: "full-access",
      });
      const before = yield* teamOf(server);
      const refused = yield* server.proposals.decide(all(proposal)).pipe(Effect.flip);
      assert.strictEqual(refused.reason, "stale");
      assert.include(refused.message, "Olavo");
      assert.deepStrictEqual(yield* teamOf(server), before);
      const [saved] = (yield* server.proposalStore.read).proposals;
      assert.strictEqual(saved!.status, "stale");
    }),
  ),
);

it.live(
  "finishes an answer a stopped server began, and keeps what it does not know in the file",
  () =>
    run(
      Effect.gen(function* () {
        const { world, server, maestro } = yield* setupCode();
        yield* propose(server, maestro);
        yield* server.crash;
        const fileSystem = yield* FileSystem.FileSystem;
        const file = `${server.config.stateDir}/team-proposals.json`;
        const saved = JSON.parse(yield* fileSystem.readFileString(file)) as {
          proposals: Array<Record<string, unknown>>;
          later?: string;
        };
        saved.proposals[0]!.status = "applying";
        saved.proposals[0]!.color = "from a later version";
        saved.proposals.push({ id: "unknown", status: "from a later version" });
        saved.later = "kept";
        yield* fileSystem.writeFileString(file, JSON.stringify(saved));

        const next = yield* boot(world);
        yield* next.proposalStore.changes.pipe(
          Stream.filter(({ data }) => data.proposals[0]?.status === "applied"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        const team = yield* teamOf(next);
        assert.lengthOf(team, TEAM.length);
        assert.deepStrictEqual(
          team.flatMap(({ role, leads }) => (leads === true ? [role] : [])),
          ["tester"],
        );
        const text = yield* fileSystem.readFileString(file);
        for (const kept of ['"later": "kept"', '"unknown"', "from a later version"]) {
          assert.include(text.replaceAll(/":(?=\S)/g, '": '), kept);
        }
      }),
    ),
);
