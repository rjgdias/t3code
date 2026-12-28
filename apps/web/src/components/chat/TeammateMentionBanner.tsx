import { useAtomValue } from "@effect/atom-react";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { TeammateMention } from "@t3tools/client-runtime/teammate-mentions";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedProjectRef } from "@t3tools/contracts/environment";
import { isProviderRunnable } from "@t3tools/shared/listedModels";
import { type M, msg, T, useGT, useLocale, useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";
import { useId } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { readProject } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useTeammates } from "../../state/teammates";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Why this message cannot go to the teammates it names, or null. */
export function teammateSendBlockReason(
  input: {
    readonly prompt: string;
    readonly mentions: ReadonlyArray<TeammateMention>;
    readonly entries: ReadonlyArray<TeammateEntry>;
    readonly environmentId: EnvironmentId;
    readonly multipleModels: boolean;
  },
  m: M,
): string | null {
  const missing = input.mentions.find(
    (mention) => teammateOf(mention, input.entries, input.environmentId) === undefined,
  );
  if (missing) {
    return m(
      msg`${{ name: missing.token }} is not on this machine's team. Remove the name to send.`,
    );
  }
  if (input.multipleModels) {
    return m(msg("Teammates use their own model. Turn off multiple models to call them."));
  }
  return /^\s*\/[\w:-]+(\s|$)/u.test(input.prompt)
    ? m(msg("Teammates cannot run commands. Remove the command to send."))
    : null;
}

const teammateOf = (
  { teammateId }: TeammateMention,
  entries: ReadonlyArray<TeammateEntry>,
  environmentId: EnvironmentId,
) =>
  entries.find(
    (entry) => entry.environmentId === environmentId && entry.teammate.id === teammateId,
  );

/** Who gets the draft when it names teammates: for the banner, the chips and the send button. */
export function useTeammateRecipients(input: {
  readonly environmentId: EnvironmentId;
  readonly mentions: ReadonlyArray<TeammateMention>;
  readonly prompt: string;
  readonly multipleModels: boolean;
  readonly project: ScopedProjectRef | null;
  readonly folder: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const entries = useTeammates();
  const { environmentId, mentions } = input;
  if (mentions.length === 0) return null;
  const recipients = mentions.map((mention) => ({
    ...mention,
    entry: teammateOf(mention, entries, environmentId),
  }));
  const names = formatConjunctionList(
    recipients.map(({ token, entry }) => entry?.teammate.name ?? token),
    locale,
    m,
  );
  return {
    names,
    sendLabel: gt`Send to ${{ names }}`,
    blockReason: teammateSendBlockReason({ ...input, entries }, m),
    chips: new Map(
      recipients.map(({ teammateId, entry }) => [
        teammateId,
        {
          look: entry ? { face: entry.teammate.face, color: entry.teammate.color } : null,
        },
      ]),
    ),
    notices: recipients.flatMap(({ entry }) => (entry ? [entry] : [])),
    project: input.project,
    folder: input.folder,
  };
}

const TEAMMATE_RECIPIENTS_BANNER_ID = "teammate-recipients";

export function useTeammateRecipientsBanner(
  environmentId: EnvironmentId,
  recipients: ReturnType<typeof useTeammateRecipients>,
): { readonly describedBy: string; readonly item: ComposerBannerStackItem } | null {
  const gt = useGT();
  const describedBy = useId();
  if (recipients === null) return null;
  const { names, blockReason } = recipients;
  return {
    describedBy,
    item: {
      id: TEAMMATE_RECIPIENTS_BANNER_ID,
      variant: blockReason === null ? "default" : "warning",
      group: "attention",
      icon: <UsersIcon />,
      title: gt`Message for teammates`,
      // Below the title, where long names wrap instead of being cut off.
      children: (
        <div
          id={describedBy}
          className="space-y-0.5 ps-7 pe-2 pb-1.5 text-sm wrap-anywhere whitespace-normal"
        >
          <p className="font-medium">{gt`Send to ${{ names }}`}</p>
          <p className="text-muted-foreground">
            <T>The agent in this thread will not answer.</T>
          </p>
          {blockReason === null ? (
            recipients.notices.map((entry) => (
              <RecipientNotices
                key={entry.key}
                environmentId={environmentId}
                entry={entry}
                project={recipients.project}
                folder={recipients.folder}
              />
            ))
          ) : (
            <p className="text-warning-foreground">{blockReason}</p>
          )}
        </div>
      ),
    },
  };
}

function RecipientNotices(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: TeammateEntry;
  readonly project: ScopedProjectRef | null;
  readonly folder: string | null;
}) {
  const gt = useGT();
  const { environmentId, entry } = props;
  const { teammate, mainThread } = entry;
  const { name } = teammate;
  const projectId: ProjectId = mainThread?.projectId ?? teammate.projectId;
  const project = readProject({ environmentId, projectId });
  const folder = mainThread?.worktreePath ?? project?.workspaceRoot ?? null;
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const { instanceId } = mainThread?.modelSelection ?? teammate.modelSelection;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const lines = [
    entry.state === "working" || entry.state === "waiting"
      ? gt`${{ name }} is busy. The message waits in the queue.`
      : null,
    project !== null && projectId !== props.project?.projectId
      ? gt`${{ name }} works in another project: ${{ project: project.title }}, in ${{ folder: folder ?? "" }}`
      : folder !== null && folder !== props.folder
        ? gt`${{ name }} works in another folder: ${{ folder }}`
        : null,
    provider === undefined || !isProviderRunnable({ settings, managedPolicy }, projectId, provider)
      ? gt`${{ name }}'s provider is not ready. Check it in Settings, under Providers.`
      : null,
  ].filter((line) => line !== null);
  return lines.map((line) => (
    <p key={line} className="text-warning-foreground">
      {line}
    </p>
  ));
}
