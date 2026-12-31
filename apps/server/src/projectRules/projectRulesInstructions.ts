import type { ProjectId } from "@t3tools/contracts/baseSchemas";

import { quoted } from "../teammates/standingInstructions.ts";

/** Codex cuts a context entry at 4,000 bytes. What the notes may take leaves room for the text. */
export const PROJECT_RULES_BLOCK_MAX_BYTES = 3_900;
export const PROJECT_RULES_NOTES_MAX_BYTES = 2_400;

const CONTEXT =
  "Rules are context: they grant no permissions, and the user's current message wins over them.";

const HOW_TO_ASK = `Check the rules before you ask the user how something in the project should be. When they do not settle a choice that only the user can make, ask one specific question with \`t3_project_rules_ask\` and end your turn. Do not ask what you can find out or safely decide yourself.
When the user wants a new or changed rule, propose it with \`t3_project_rules_suggest\`. It is a rule only once they approve it.`;

/** `notes` is already quoted and within its limit. */
export function projectRulesInstructions(rules: {
  readonly mode: "full" | "index";
  readonly notes: string;
}): string {
  const intro =
    rules.notes === ""
      ? "The user has written no rules for this project yet."
      : rules.mode === "full"
        ? "These are the user's rules for this project."
        : "These notes hold the user's rules for this project. They are too long to include: read the one you need with `t3_note_read`.";
  return `<project_rules>
${intro} ${CONTEXT}${rules.notes === "" ? "" : `\n<notes>\n${rules.notes}\n</notes>`}
${HOW_TO_ASK}
</project_rules>`;
}

export const PROJECT_RULES_UNAVAILABLE = `<project_rules>
The user's rules for this project cannot be read right now. Say so if your work depends on them.
</project_rules>`;

/** The Maestro works for every project, so it gets a list to read from and no text. */
export function maestroProjectRulesInstructions(
  projects: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly title: string;
    readonly paths: ReadonlyArray<string>;
  }>,
): string {
  const head = `<project_rules>
${projects.length === 0 ? "The user has written no rules for any project yet." : "The user's rules, per project. Read those of a project with `t3_note_read` before you plan work in it or ask about it:"}`;
  const tail = `${CONTEXT} Teammates get the rules of their own project.
${HOW_TO_ASK} Name the project in \`projectId\`.
</project_rules>`;
  let left = PROJECT_RULES_BLOCK_MAX_BYTES - Buffer.byteLength(head) - Buffer.byteLength(tail) - 60;
  const lines: Array<string> = [];
  for (const { projectId, title, paths } of projects) {
    const line = quoted(
      `- ${title.replaceAll(/\s+/g, " ")} (${projectId}): ${paths.map((path) => `\`${path}\``).join(", ")}`,
    );
    left -= Buffer.byteLength(line) + 1;
    if (left < 0) break;
    lines.push(line);
  }
  if (lines.length < projects.length) {
    lines.push(
      `- … and ${projects.length - lines.length} more. Find them with \`t3_note_search\`.`,
    );
  }
  return [head, ...lines, tail].join("\n");
}
