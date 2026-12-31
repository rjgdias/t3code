import { orderTeammates, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BookOpenIcon,
  CrownIcon,
  MoreHorizontalIcon,
  NetworkIcon,
  PlusIcon,
  UsersRoundIcon,
} from "lucide-react";

import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { SIDEBAR_NAVIGATION_LABELS } from "../sidebar/navigationEntries";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Menu, MenuTrigger } from "../ui/menu";
import { openTeammateDialog } from "./teammateDialogStore";
import { TeammateCrown } from "./TeammateCrown";
import { TEAMMATE_STATE_LABELS, TeammateFace } from "./TeammateFace";
import { teammatePageParams, TeammateMenuPopup } from "./TeammateMenu";
import { useCreateMaestro } from "./useCreateMaestro";

function TeammateSettingsRow({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { teammate, state } = entry;
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <TeammateFace face={teammate.face} color={teammate.color} />
          <Link
            to="/teammates/$environmentId/$teammateId"
            params={teammatePageParams(entry)}
            dir={textDirection(teammate.name)}
            className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {teammate.name}
          </Link>
          <TeammateCrown entry={entry} />
        </span>
      }
      description={
        <span dir="auto" className="line-clamp-2">
          {teammate.job}
        </span>
      }
      status={
        teammate.hidden
          ? gt`${{ state: m(TEAMMATE_STATE_LABELS[state]) }} · Hidden from the sidebar`
          : m(TEAMMATE_STATE_LABELS[state])
      }
      control={
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Actions for ${{ name: teammate.name }}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <TeammateMenuPopup entry={entry} />
        </Menu>
      }
    />
  );
}

export function TeammatesSettings() {
  const gt = useGT();
  const m = useMessages();
  const section = useSearchableSetting()("teammates");
  const supporting = useTeammateEnvironments();
  const entries = useTeammates();
  const { environments } = useEnvironments();
  const canCreate = useEnvironmentsWithScope(supporting, AuthOrchestrationOperateScope).size > 0;
  const createMaestro = useCreateMaestro();
  const labelOf = (id: string) =>
    environments.find(({ environmentId }) => environmentId === id)?.label ?? id;
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...section}
        variant="plain"
        description={
          <T>
            Agents with a name, a job and a conversation that stays. They use the same permissions
            as your other threads.
          </T>
        }
        headerAction={
          <div className="flex flex-wrap justify-end gap-1">
            {entries.length > 0 ? (
              <Button size="xs" variant="ghost-muted" render={<Link to="/canvas" />}>
                <NetworkIcon />
                {m(SIDEBAR_NAVIGATION_LABELS.canvas)}
              </Button>
            ) : null}
            {createMaestro ? (
              <Button size="xs" variant="ghost-muted" onClick={createMaestro}>
                <CrownIcon />
                <T context="title and button, makes the environment's Maestro">
                  Create the Maestro
                </T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => openTeammateDialog({ kind: "guide" })}
            >
              <BookOpenIcon />
              <T>How to build a good team</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canCreate}
              onClick={() => openTeammateDialog({ kind: "team" })}
            >
              <UsersRoundIcon />
              <T>Create a code team</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canCreate}
              onClick={() => openTeammateDialog({ kind: "create" })}
            >
              <PlusIcon />
              <T>New teammate</T>
            </Button>
          </div>
        }
      >
        {supporting.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Teammates are not available here</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Connect an environment to see its teammates. If one is connected, it runs an older
                  T3 Code: update it.
                </T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="space-y-8">
            {supporting.map(({ environmentId, storageProblem, loaded, failed }) => {
              const own = orderTeammates(
                entries.filter((entry) => entry.environmentId === environmentId),
                [],
              );
              const label = labelOf(environmentId);
              return (
                <SettingsSection
                  key={environmentId}
                  title={label}
                  hideTitle={supporting.length === 1}
                >
                  {storageProblem !== null ? (
                    <SettingsRow
                      role="alert"
                      title={gt`The teammates file has a problem`}
                      description={
                        storageProblem === "damaged" ? (
                          <T>
                            Part of the file could not be read. A copy is kept next to it before the
                            next change is saved.
                          </T>
                        ) : (
                          <T>
                            The file exists but could not be read, so changes are off. Check its
                            permissions on that machine and restart T3 Code.
                          </T>
                        )
                      }
                    />
                  ) : null}
                  {own.map((entry) => (
                    <TeammateSettingsRow key={entry.key} entry={entry} />
                  ))}
                  {own.length === 0 && storageProblem === null ? (
                    <SettingsRow
                      title={
                        failed ? (
                          <T>
                            Could not load the teammates of <Var>{label}</Var>
                          </T>
                        ) : loaded ? (
                          <T>No teammates yet</T>
                        ) : (
                          <T>Loading teammates…</T>
                        )
                      }
                    />
                  ) : null}
                </SettingsSection>
              );
            })}
          </div>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
