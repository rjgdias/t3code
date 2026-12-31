import {
  type CodeWorktreePerson,
  type CodeWorktreeRow,
  codeWorktreeRows,
} from "@t3tools/client-runtime/state/project-code";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { TeammateState } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROJECT_CODE_WORKTREE_LIMIT } from "@t3tools/contracts/projectCode";
import { fileBasename } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { type Msg, msg, part, plural, T, useGT, useMessages } from "gt-react";
import { FolderGitIcon, FolderIcon, MessageSquareIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { useFactoryState } from "../../state/factory";
import { useMaestroState } from "../../state/maestro";
import { projectCodeEnvironment } from "../../state/projectCode";
import { useEnvironmentQuery } from "../../state/query";
import { useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { CodeDiffPane } from "./CodeDiff";
import { BranchName } from "./CodeHeader";
import { CodeRow } from "./CodeRow";
import { CodeNote, type CodeSize, CodeSplit, CodeStrip } from "./CodeSplit";

const STATES: Readonly<Partial<Record<TeammateState, readonly [string | Msg, string]>>> = {
  waiting: [msg({ context: "a thread, in a list" })`waits for you`, "text-warning-foreground"],
  working: [msg({ context: "a thread, in a list" })`working`, "text-info-foreground"],
  failed: [msg({ context: "a thread, in a list" })`has a problem`, "text-destructive-foreground"],
  limited: [msg({ context: "a thread, in a list" })`at its limit`, "text-warning-foreground"],
  offline: [msg({ context: "a thread, in a list" })`not connected`, "text-muted-foreground"],
};

const StateText = ({ state }: { readonly state: TeammateState }) => {
  const m = useMessages();
  const text = STATES[state];
  return text === undefined ? null : (
    <span className={cn("shrink-0 text-xs", text[1])}>{m(text[0])}</span>
  );
};

/** Who works in each thread: in a pair that works blind too, as the Board names them. */
function usePeople(environmentId: EnvironmentId): ReadonlyMap<ThreadId, CodeWorktreePerson> {
  const teammates = useTeammates();
  const maestro = useMaestroState(environmentId);
  const factory = useFactoryState(environmentId);
  const people = new Map<ThreadId, CodeWorktreePerson>();
  for (const { teammate, ...entry } of teammates) {
    if (entry.environmentId !== environmentId) continue;
    for (const id of [teammate.mainThreadId, ...teammate.teamThreadIds]) people.set(id, teammate);
  }
  for (const { threadId, person } of maestro?.plans.flatMap(({ jobs }) => jobs) ?? []) {
    if (threadId !== null) people.set(threadId, person);
  }
  for (const { writers, reviewers } of factory?.pairs ?? []) {
    for (const { threadId, person } of [...writers, ...reviewers]) {
      if (threadId !== null) people.set(threadId, person);
    }
  }
  return people;
}

export function CodeWorktrees(props: {
  readonly project: EnvironmentProject;
  readonly size: CodeSize;
  readonly worktree: string | null;
  readonly file: string | null;
  readonly onWorktree: (path: string | null) => void;
  readonly onFile: (file: string) => void;
  /** The files of a diff are named from here, also when the project's folder is inside it. */
  readonly repositoryRoot: string;
  /** Opens a file of that folder. Null where no editor can. */
  readonly onEditor: ((path: string, folder: string) => void) | null;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = props.project;
  const query = useEnvironmentQuery(
    projectCodeEnvironment.worktrees({ environmentId, input: { projectId } }),
  );
  const people = usePeople(environmentId);
  const threads = useQuietThreadShells().filter((thread) => thread.environmentId === environmentId);
  const rows =
    query.data === null
      ? null
      : codeWorktreeRows({ projectId, worktrees: query.data.worktrees, threads, people });
  const open = rows?.find(({ worktree }) => worktree.path === props.worktree) ?? null;
  const list =
    rows === null ? (
      query.error === null ? (
        <CodeNote isLoading>
          <T>Reading the worktrees…</T>
        </CodeNote>
      ) : (
        <CodeNote isError>
          <T>The worktrees could not be read.</T>
          <Button size="sm" variant="outline" onClick={query.refresh}>
            <T>Try again</T>
          </Button>
        </CodeNote>
      )
    ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {query.data?.truncated ? (
          <CodeStrip>{gt`Showing ${{ count: PROJECT_CODE_WORKTREE_LIMIT }} worktrees`}</CodeStrip>
        ) : null}
        <ul className="m-0 p-0">
          {rows.map((row) => (
            <WorktreeRow
              key={row.worktree.path}
              row={row}
              isOpen={row === open}
              onOpen={() => props.onWorktree(row.worktree.path)}
            />
          ))}
        </ul>
      </div>
    );
  return (
    <CodeSplit
      size={props.size}
      list={list}
      listLabel={gt`Worktrees`}
      contentLabel={gt`Worktree`}
      isOpen={props.worktree !== null}
      onBack={() => props.onWorktree(null)}
    >
      {rows === null ? null : props.worktree === null ? (
        <CodeNote>
          <T>Choose a folder to see who works in it and what changed.</T>
        </CodeNote>
      ) : open === null ? (
        <CodeNote>
          <T>This worktree no longer exists</T>
          <Button size="sm" variant="outline" onClick={() => props.onWorktree(null)}>
            <T>Back to the list</T>
          </Button>
        </CodeNote>
      ) : (
        <Worktree
          key={open.worktree.path}
          environmentId={environmentId}
          row={open}
          size={props.size}
          file={props.file}
          onFile={props.onFile}
          repositoryRoot={props.repositoryRoot}
          onEditor={props.onEditor}
        />
      )}
    </CodeSplit>
  );
}

function WorktreeRow(props: {
  readonly row: CodeWorktreeRow;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { worktree, threads, threadCount, state } = props.row;
  const lead = threads[0];
  const more = threadCount - 1;
  const changed = worktree.changedFiles;
  const name = worktree.isProjectFolder ? gt`Project folder` : fileBasename(worktree.path);
  return (
    <CodeRow
      isOpen={props.isOpen}
      icon={
        lead?.person ? (
          <TeammateFace face={lead.person.face} color={lead.person.color} className="size-5.5" />
        ) : (
          <span
            aria-hidden
            className="flex size-5.5 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4"
          >
            {worktree.isProjectFolder ? (
              <FolderIcon />
            ) : lead ? (
              <MessageSquareIcon />
            ) : (
              <FolderGitIcon />
            )}
          </span>
        )
      }
      title={
        <span dir="auto">
          {lead === undefined || worktree.isProjectFolder ? name : lead.title || name}
        </span>
      }
      end={<StateText state={state} />}
      detail={
        <>
          {worktree.isProjectFolder && lead ? (
            <span className="min-w-0 truncate" dir="auto">
              {lead.title}
            </span>
          ) : worktree.branch === null ? null : (
            <BranchName name={worktree.branch} />
          )}
          {more > 0 ? (
            <>
              <span aria-hidden className="shrink-0 tabular-nums">
                +{more}
              </span>
              <span className="sr-only">
                {gt`${plural({ count: more }, { one: part`+${{ count: more }} thread`, other: part`+${{ count: more }} threads` })}`}
              </span>
            </>
          ) : null}
          <span
            className={cn(
              "ms-auto shrink-0 tabular-nums",
              !worktree.exists && "text-warning-foreground",
            )}
          >
            {!worktree.exists
              ? gt`Folder not found`
              : changed === null
                ? gt`Could not count`
                : changed === 0
                  ? gt`No changes`
                  : gt`${plural({ count: changed }, { one: part`${{ count: changed }} changed file`, other: part`${{ count: changed }} changed files` })}`}
          </span>
        </>
      }
      onOpen={props.onOpen}
    />
  );
}

function Worktree(props: {
  readonly environmentId: EnvironmentId;
  readonly row: CodeWorktreeRow;
  readonly size: CodeSize;
  readonly file: string | null;
  readonly onFile: (file: string) => void;
  readonly repositoryRoot: string;
  readonly onEditor: ((path: string, folder: string) => void) | null;
}) {
  const gt = useGT();
  const { environmentId, onEditor } = props;
  const { worktree, threads, threadCount } = props.row;
  const checkout = worktree.isProjectFolder ? props.repositoryRoot : worktree.path;
  const hidden = threadCount - threads.length;
  return (
    <>
      <div className="max-h-[40%] shrink-0 overflow-y-auto border-b border-border/60 px-4 py-3">
        <h2 className="text-sm font-semibold wrap-break-word" dir="auto">
          {worktree.isProjectFolder ? gt`Project folder` : fileBasename(worktree.path)}
        </h2>
        <p dir="ltr" className="mt-0.5 text-start text-xs wrap-anywhere text-muted-foreground">
          {worktree.path}
        </p>
        {threads.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            <T>No open thread works here.</T>
          </p>
        ) : (
          <ul className="m-0 mt-2 p-0">
            {threads.map(({ id, title, person, state }) => (
              <li key={id} className="flex min-h-9 list-none items-center gap-2.5 text-sm">
                {person === null ? (
                  <MessageSquareIcon aria-hidden className="mx-0.75 size-4 shrink-0" />
                ) : (
                  <TeammateFace face={person.face} color={person.color} className="size-5.5" />
                )}
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span dir={textDirection(title)} className="truncate">
                    {title || gt`Untitled thread`}
                  </span>
                  {person === null ? null : (
                    <span dir="auto" className="shrink-0 text-xs text-muted-foreground">
                      {person.name}
                    </span>
                  )}
                </span>
                <StateText state={state} />
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt`Open thread ${{ title: title || gt`Untitled thread` }}`}
                  render={
                    <Link to="/$environmentId/$threadId" params={{ environmentId, threadId: id }} />
                  }
                >
                  <T>Open thread</T>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {hidden > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {gt`${plural({ count: hidden }, { one: part`and ${{ count: hidden }} more thread`, other: part`and ${{ count: hidden }} more threads` })}`}
          </p>
        ) : null}
      </div>
      {!worktree.exists ? (
        <CodeNote>
          <T>The folder was not found</T>
        </CodeNote>
      ) : !worktree.canReadChanges ? (
        <CodeNote>
          <T>Created outside the app. Its changes cannot be opened here.</T>
        </CodeNote>
      ) : (
        <CodeDiffPane
          target={{ environmentId, cwd: worktree.path, commit: null }}
          size={props.size}
          file={props.file}
          onFile={props.onFile}
          onEditor={onEditor === null ? null : (path) => onEditor(path, checkout)}
          loading={
            <CodeNote isLoading>
              <T>Reading the changes…</T>
            </CodeNote>
          }
          empty={
            <CodeNote>
              <T>Everything is committed</T>
            </CodeNote>
          }
          renderError={(retry) => (
            <CodeNote isError>
              <T>The changes could not be read.</T>
              <Button size="sm" variant="outline" onClick={retry}>
                <T>Try again</T>
              </Button>
            </CodeNote>
          )}
        />
      )}
    </>
  );
}
