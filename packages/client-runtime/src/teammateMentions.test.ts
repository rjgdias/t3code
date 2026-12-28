import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TeammateId } from "@t3tools/contracts/teammate";

import type { TeammateEntry } from "./state/teammates.ts";
import {
  matchComposerTeammates,
  newTeammateMention,
  plainTeammateMentions,
  survivingTeammateMentions,
} from "./teammateMentions.ts";

const id = (value: string) => TeammateId.make(value);
const lia = newTeammateMention({ id: id("lia"), name: "Lia" }, "", 4);

describe("teammate mentions", () => {
  it("follows a mention through changes around it and drops it with its own text", () => {
    const prompt = `Ask @"Lia" about it`;
    const after = (next: string) => survivingTeammateMentions(prompt, next, [lia]);
    expect(after(`Please ask @"Lia" about it`)).toEqual([{ ...lia, start: 11 }]);
    expect(after(`Ask @"Lia" about it, today`)).toEqual([lia]);
    expect(after("Ask  about it")).toEqual([]);
    expect(after("")).toEqual([]);
    expect(survivingTeammateMentions("", prompt, after(""))).toEqual([]);
  });

  it("does not hand a mention over to a copy of its text", () => {
    expect(survivingTeammateMentions(`Ask @"Lia", @"Lia"`, `Ask , @"Lia"`, [lia])).toEqual([]);
  });

  it("tells two teammates of one name apart and sends plain names", () => {
    const second = newTeammateMention({ id: id("lia-2"), name: 'L"ia' }, `@"L ia" hi`, 0);
    expect(second.token).toBe("L ia 2");
    expect(plainTeammateMentions(`@"Lia" and @"src/app.ts" now`, [lia])).toBe(
      `Lia and @"src/app.ts" now`,
    );
  });
});

describe("matchComposerTeammates", () => {
  const environmentId = EnvironmentId.make("here");
  const entry = (name: string, job: string, over: Partial<TeammateEntry> = {}) =>
    ({
      key: `here:${name}`,
      environmentId,
      teammate: {
        id: id(name),
        name,
        job,
        mainThreadId: ThreadId.make(`main-${name}`),
        projectId: ProjectId.make(name === "Rita" ? "site" : "shop"),
      },
      mainThread: null,
      ...over,
    }) as TeammateEntry;
  const entries = [
    entry("Rita", "Writes docs"),
    entry("Revisor", "Review code"),
    entry("Far", "Review", { environmentId: EnvironmentId.make("elsewhere") }),
    entry("Bob", "Runs tests"),
    entry("Lia", "Plans"),
    entry("Max", "Codes"),
  ];
  const match = (query: string, over: object = {}) => {
    const { items, placement } = matchComposerTeammates({
      entries,
      environmentId,
      threadId: ThreadId.make("main-Bob"),
      projectId: ProjectId.make("shop"),
      projects: [],
      mentions: [],
      query,
      ...over,
    });
    return [placement, ...items.map(({ label }) => label)];
  };

  it("leads with this project and names that match, and leaves path searches to the files", () => {
    expect(match("")).toEqual(["first", "Revisor", "Lia", "Max", "Rita"]);
    expect(match("rev")).toEqual(["first", "Revisor"]);
    expect(match("doc")).toEqual(["last", "Rita"]);
    expect(match("rita.")).toEqual(["last"]);
    expect(match("bob")).toEqual(["last"]);
  });

  it("leaves out who is already in the message and marks a full one", () => {
    const mentions = ["Rita", "Lia", "Max"].map((name) => ({
      teammateId: id(name),
      token: name,
      start: 0,
    }));
    const { items } = matchComposerTeammates({
      entries,
      environmentId,
      threadId: null,
      projectId: null,
      projects: [],
      mentions,
      query: "",
    });
    expect(items.map(({ label, full }) => [label, full])).toEqual([
      ["Revisor", true],
      ["Bob", true],
    ]);
  });
});
