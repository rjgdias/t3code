import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ContactRoundIcon,
  CrownIcon,
  EyeIcon,
  NetworkIcon,
  UserRoundPlusIcon,
  UsersRoundIcon,
} from "lucide-react";

import { useEnvironments } from "../state/environments";
import { useMaestroEnvironmentIds } from "../state/maestro";
import { useEnvironmentsWithScope } from "../state/session";
import { useTeammateEnvironments, useTeammates } from "../state/teammates";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "./CommandPalette.logic";
import { ALL_PROJECTS } from "./teammates/canvas/canvasMemory";
import { TEAMMATE_STATE_LABELS, TeammateFace } from "./teammates/TeammateFace";
import { teammatePageParams } from "./teammates/TeammateMenu";
import { openTeammateDialog, projectOfThread } from "./teammates/teammateDialogStore";
import { useCreateMaestro } from "./teammates/useCreateMaestro";
import { useTeammateActions } from "./teammates/useTeammateActions";

export function useCommandPaletteTeammateItems(
  activeThread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | null,
): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const supporting = useTeammateEnvironments();
  const operable = useEnvironmentsWithScope(supporting, AuthOrchestrationOperateScope);
  const teammates = useTeammates();
  const { environments } = useEnvironments();
  const actions = useTeammateActions();
  const createMaestro = useCreateMaestro();
  const maestroIds = useMaestroEnvironmentIds();
  const overview =
    activeThread !== null && maestroIds.has(activeThread.environmentId)
      ? activeThread.environmentId
      : supporting.find(({ environmentId }) => maestroIds.has(environmentId))?.environmentId;
  if (supporting.length === 0) return [];
  const maestros = teammates.filter(({ teammate }) => isMaestro(teammate));

  const severalEnvironments = new Set(teammates.map((entry) => entry.environmentId)).size > 1;
  return [
    ...(operable.size === 0
      ? []
      : [
          {
            kind: "action" as const,
            value: "action:new-teammate",
            searchTerms: ["new teammate", "create agent", "permanent agent"],
            title: gt`New teammate`,
            icon: <UserRoundPlusIcon className={ITEM_ICON_CLASS} />,
            run: async () =>
              openTeammateDialog({ kind: "create", ...projectOfThread(activeThread) }),
          },
          {
            kind: "action" as const,
            value: "action:create-code-team",
            searchTerms: ["create code team", "planner", "reviewer", "tester", "agents"],
            title: gt`Create a code team`,
            icon: <UsersRoundIcon className={ITEM_ICON_CLASS} />,
            run: async () => openTeammateDialog({ kind: "team", ...projectOfThread(activeThread) }),
          },
        ]),
    ...(createMaestro === null
      ? []
      : [
          {
            kind: "action" as const,
            value: "action:create-maestro",
            searchTerms: ["create maestro", "orchestrator", "coordinator", "plan", "split work"],
            title: gt({
              context: "title and button, makes the environment's Maestro",
            })`Create the Maestro`,
            icon: <CrownIcon className={ITEM_ICON_CLASS} />,
            run: async () => createMaestro(),
          },
        ]),
    ...maestros.map((entry) => ({
      kind: "action" as const,
      value: `action:open-central:${entry.key}`,
      searchTerms: ["central", "maestro", "waiting for me", "board", "rules", "results"],
      title: gt`Open the Central`,
      description:
        maestros.length > 1
          ? environments.find(({ environmentId }) => environmentId === entry.environmentId)?.label
          : undefined,
      icon: <CrownIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/central",
          search: { environmentId: entry.environmentId },
        });
      },
    })),
    ...(overview === undefined
      ? []
      : [
          {
            kind: "action" as const,
            value: "action:teammate-canvas-all",
            searchTerms: ["canvas", "all projects", "maestro", "map", "who is working"],
            title: gt`Open the canvas of all projects`,
            icon: <NetworkIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              await navigate({
                to: "/canvas",
                search: { env: overview, project: ALL_PROJECTS },
              });
            },
          },
        ]),
    {
      kind: "action",
      value: "action:teammate-canvas",
      searchTerms: ["canvas", "teammates", "orchestration", "map", "requests", "who is working"],
      title: gt`Open the teammates' canvas`,
      icon: <NetworkIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/canvas",
          search: activeThread
            ? { env: activeThread.environmentId, project: activeThread.projectId }
            : {},
        });
      },
    },
    {
      kind: "action",
      value: "action:manage-teammates",
      searchTerms: ["teammates", "agents", "settings"],
      title: gt`Manage teammates`,
      icon: <UsersRoundIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/teammates" });
      },
    },
    ...teammates.flatMap((entry): ReadonlyArray<CommandPaletteActionItem> => {
      const { teammate } = entry;
      const machine = severalEnvironments
        ? environments.find(({ environmentId }) => environmentId === entry.environmentId)?.label
        : undefined;
      const state = m(TEAMMATE_STATE_LABELS[entry.state]);
      return [
        {
          kind: "action",
          value: `action:open-teammate:${entry.key}`,
          searchTerms: ["open teammate", teammate.name],
          title: isMaestro(teammate)
            ? gt`Open the conversation with ${{ name: teammate.name }}`
            : gt`Open ${{ name: teammate.name }}`,
          description: machine ? `${state} · ${machine}` : state,
          icon: <TeammateFace face={teammate.face} color={teammate.color} className="size-4" />,
          run: () => actions.openConversation(entry),
        },
        {
          kind: "action",
          value: `action:open-teammate-page:${entry.key}`,
          searchTerms: ["open teammate page", "memory", "routines", teammate.name],
          title: gt`Open ${{ name: teammate.name }}'s page`,
          description: machine,
          icon: <ContactRoundIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            await navigate({
              to: "/teammates/$environmentId/$teammateId",
              params: teammatePageParams(entry),
            });
          },
        },
        ...(teammate.hidden && operable.has(entry.environmentId)
          ? [
              {
                kind: "action" as const,
                value: `action:show-teammate:${entry.key}`,
                searchTerms: ["show teammate", "unhide", teammate.name],
                title: gt`Show ${{ name: teammate.name }} in the sidebar`,
                icon: <EyeIcon className={ITEM_ICON_CLASS} />,
                run: () => actions.show(entry),
              },
            ]
          : []),
      ];
    }),
  ];
}
