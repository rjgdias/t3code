import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerConfig } from "@t3tools/contracts/server";
import { TEAMMATE_JOB_MAX_BYTES, teammateJobBytes } from "@t3tools/contracts/teammate";

import { CODE_TEAM_ROLES, suggestCodeTeam, suggestedModelOf } from "./codeTeam.ts";

const project = { id: ProjectId.make("project") };
const provider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<string>,
  extra = {},
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  ...extra,
});
const suggest = (...providers: ReadonlyArray<object>) => {
  const { mix, writer, checker } = suggestCodeTeam(
    { settings: DEFAULT_SERVER_SETTINGS, providers } as unknown as ServerConfig,
    project,
  );
  return [mix, writer?.model, checker?.model];
};

describe("suggestCodeTeam", () => {
  const claude = provider("claudeAgent", "claudeAgent", ["opus", "haiku"]);
  const codex = provider("codex", "codex", ["gpt"]);

  it("has Claude write and Codex check, whichever is listed first", () => {
    expect(suggest(claude, codex)).toEqual(["two-providers", "opus", "gpt"]);
    expect(suggest(codex, claude)).toEqual(["two-providers", "opus", "gpt"]);
    expect(suggest(codex, provider("grok", "grok", ["grok-5"]))).toEqual([
      "two-providers",
      "grok-5",
      "gpt",
    ]);
  });

  it("gives the second of a pair the other model, also with Claude alone", () => {
    const pick = (role: string, providers: ReadonlyArray<object>) => {
      const suggestion = suggestCodeTeam(
        { settings: DEFAULT_SERVER_SETTINGS, providers } as unknown as ServerConfig,
        project,
      );
      const roleOf = (name: string) => CODE_TEAM_ROLES.find((one) => one.role === name)!;
      const first = suggestedModelOf(roleOf(role), suggestion, null);
      return [first, suggestedModelOf(roleOf(`${role}-2`), suggestion, first)].map(
        (one) => one?.model,
      );
    };
    expect(pick("programmer", [claude])).toEqual(["opus", "haiku"]);
    expect(pick("reviewer", [claude])).toEqual(["haiku", "opus"]);
    expect(pick("programmer", [claude, codex])).toEqual(["opus", "gpt"]);
  });

  it("does not count two accounts, or a provider that is not ready, as a second provider", () => {
    expect(suggest(claude, provider("work", "claudeAgent", ["opus"]))).toEqual([
      "two-models",
      "opus",
      "haiku",
    ]);
    expect(suggest(codex, { ...claude, installed: false })).toEqual(["one-model", "gpt", "gpt"]);
    expect(suggest()).toEqual(["none", undefined, undefined]);
  });
});

it("keeps every job within the limit", () => {
  for (const { job } of CODE_TEAM_ROLES) {
    expect(teammateJobBytes(job)).toBeLessThanOrEqual(TEAMMATE_JOB_MAX_BYTES);
  }
});
