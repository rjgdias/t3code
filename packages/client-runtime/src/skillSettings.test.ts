import type { ListedSkill } from "@t3tools/contracts/agentSkills";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { skillFolderName, skillReach, skillSwitch } from "./skillSettings.ts";

const [one, two] = [ProjectId.make("one"), ProjectId.make("two")];

describe("skill settings", () => {
  it("lets a project's own choice win over the environment's, whatever the case", () => {
    const settings = {
      disabledSkills: ["Review"],
      projectSettingsOverrides: {
        [one]: { disabledSkills: { REVIEW: false } },
        [two]: { disabledSkills: { other: true } },
      },
    };
    expect(skillSwitch(settings, "review", [])).toEqual({ off: true, from: "environment" });
    expect(skillSwitch(settings, "review", [one])).toEqual({ off: false, from: "project" });
    expect(skillSwitch(settings, "review", [two])).toEqual({ off: true, from: "environment" });
    // One checkout uses it, so the project as a whole isn't off.
    expect(skillSwitch(settings, "review", [one, two])).toEqual({ off: false, from: "mixed" });
    expect(skillSwitch(settings, "other", [one, two])).toEqual({ off: false, from: "mixed" });
  });

  it("separates the agents that skip a skill from those that may still use it", () => {
    const agent = (id: string, canDisable: boolean) => ({
      instanceId: ProviderInstanceId.make(id),
      path: `/${id}`,
      canDisable,
    });
    const skill: ListedSkill = {
      name: "review",
      source: "user",
      agents: [agent("claudeAgent", true), agent("grok", false)],
    };
    expect(skillReach(skill)).toEqual({ obeying: ["claudeAgent"], ignoring: ["grok"] });
  });

  it("makes a folder name every system accepts from the name people write", () => {
    expect(skillFolderName("  Revisão de código: ação! ")).toBe("revisao-de-codigo-acao");
    // Cutting a long name can't leave a hyphen at its end.
    expect(skillFolderName(`${"a".repeat(63)} b`)).toBe("a".repeat(63));
  });
});
