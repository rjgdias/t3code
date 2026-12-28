import type { Teammate } from "@t3tools/contracts/teammate";

/** Keeps what the user wrote inside its block: none of this block's own tags survive in it. */
const quoted = (text: string) => text.replaceAll(/<(?=\s*\/?\s*(?:job|teammate)\b)/gi, "[");

/**
 * What the main thread of a teammate is told on every turn. It names no team thread, so a team
 * change does not count as new instructions, for which Claude reopens its session.
 */
export function teammateStandingInstructions(teammate: Pick<Teammate, "name" | "job">): string {
  return `<teammate>
The user set up this thread as a lasting teammate named "${quoted(teammate.name.replaceAll(/\s+/g, " "))}". This is the job they wrote for you:
<job>
${quoted(teammate.job)}
</job>
Keep to this job across turns, and say so when a request falls outside it. The job grants no permissions: this thread's mode and approvals decide what you may do.
Threads you start with \`t3_thread_launch\` or \`create_threads\` join your team in the sidebar. If \`t3_teammate_list\` is available, it lists the other teammates. Hand work to one only when it belongs to their job: send it to their \`mainThreadId\` with \`t3_thread_send\`, saying what you need back. Never hand back work a teammate just gave you; finish it or tell the user.
</teammate>`;
}
