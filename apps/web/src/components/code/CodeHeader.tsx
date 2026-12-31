import { codeProjectKey } from "@t3tools/client-runtime/state/project-code";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ProjectCodeOverview } from "@t3tools/contracts/projectCode";
import { T, useGT } from "gt-react";
import { GitBranchIcon, GitCommitHorizontalIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { SquarePenIcon } from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { useEnvironments } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { CodeSize } from "./CodeSplit";

export function CodeHeader(props: {
  readonly size: CodeSize;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly project: EnvironmentProject | null;
  readonly isChoosing: boolean;
  readonly onChoosing: (isChoosing: boolean) => void;
  readonly onProject: (project: EnvironmentProject) => void;
  readonly isRefreshing: boolean;
  readonly onRefresh: (() => void) | null;
  readonly onEditor: (() => void) | null;
  readonly onNewThread: (() => void) | null;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { project, projects } = props;
  const labelOf = (id: string) =>
    environments.find(({ environmentId }) => environmentId === id)?.label ?? id;
  const hasMachines = new Set(projects.map(({ environmentId }) => environmentId)).size > 1;
  return (
    <WorkspacePageHeader electron={isElectron} className="border-b border-border/60">
      <WorkspaceBreadcrumb ariaLabel={gt`Code breadcrumb`} className="flex-1">
        <WorkspaceBreadcrumbItem current={project === null}>
          <h1 className="shrink-0 font-semibold text-foreground">
            <T context="page with a project's changes, history and files">Code</T>
          </h1>
        </WorkspaceBreadcrumbItem>
        {project === null ? null : (
          <>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <Select
                open={props.isChoosing}
                onOpenChange={props.onChoosing}
                value={codeProjectKey(project)}
                onValueChange={(key) => {
                  const next = projects.find((one) => codeProjectKey(one) === key);
                  if (next) props.onProject(next);
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-auto min-w-0 max-w-72 [-webkit-app-region:no-drag]"
                  aria-label={gt`Project`}
                >
                  <SelectValue>
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectFavicon project={project} className="size-4" />
                      <span className="truncate" dir={textDirection(project.title)}>
                        {project.title}
                      </span>
                      {hasMachines ? (
                        <span className="truncate text-xs text-muted-foreground" dir="auto">
                          {labelOf(project.environmentId)}
                        </span>
                      ) : null}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((one) => (
                    <SelectItem
                      key={codeProjectKey(one)}
                      value={codeProjectKey(one)}
                      label={one.title}
                    >
                      <span className="block max-w-72 truncate" dir={textDirection(one.title)}>
                        {one.title}
                      </span>
                      {hasMachines ? (
                        <span className="block max-w-72 truncate text-xs text-muted-foreground">
                          {labelOf(one.environmentId)}
                        </span>
                      ) : null}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </WorkspaceBreadcrumbItem>
          </>
        )}
      </WorkspaceBreadcrumb>
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        {props.onRefresh === null ? null : (
          <SharedTooltipTrigger
            label={gt`Refresh`}
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`Refresh`}
                aria-busy={props.isRefreshing}
                onClick={props.onRefresh}
              />
            }
          >
            <RefreshIcon refreshing={props.isRefreshing} />
          </SharedTooltipTrigger>
        )}
        {props.onEditor === null ? null : (
          <HeaderAction
            hasLabel={props.size === "wide"}
            label={gt`Open in editor`}
            icon={<SquareArrowOutUpRightIcon />}
            onClick={props.onEditor}
          />
        )}
        {props.onNewThread === null ? null : (
          <HeaderAction
            hasLabel={props.size === "wide"}
            label={gt`New thread`}
            icon={<SquarePenIcon />}
            onClick={props.onNewThread}
          />
        )}
      </div>
    </WorkspacePageHeader>
  );
}

function HeaderAction(props: {
  readonly hasLabel: boolean;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}) {
  if (props.hasLabel) {
    return (
      <Button size="sm" variant="ghost" onClick={props.onClick}>
        {props.icon}
        {props.label}
      </Button>
    );
  }
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <Button size="icon-sm" variant="ghost" aria-label={props.label} onClick={props.onClick} />
      }
    >
      {props.icon}
    </SharedTooltipTrigger>
  );
}

const BRANCH_END = 12;

/** Cut in the middle: branches of one kind differ at the end. */
export function BranchName({ name }: { readonly name: string }) {
  const cut = name.length > BRANCH_END * 2 ? name.length - BRANCH_END : name.length;
  return (
    <SharedTooltipTrigger label={name} render={<span dir="ltr" className="flex min-w-0" />}>
      <span className="truncate whitespace-pre">{name.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{name.slice(cut)}</span>
    </SharedTooltipTrigger>
  );
}

/** Where the project stands: its branch, and how far that is from the remote one. */
export function CodeGitStatus({
  overview,
}: {
  readonly overview: Extract<ProjectCodeOverview, { readonly _tag: "ready" }>;
}) {
  const gt = useGT();
  const { branch, headSha, upstream } = overview;
  if (branch === null) {
    const sha = headSha?.slice(0, 7) ?? "";
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-sm">
        <GitCommitHorizontalIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{gt`Detached commit ${{ sha }}`}</span>
      </p>
    );
  }
  const position = (() => {
    if (upstream === null) return gt`No remote branch`;
    const { name, ahead, behind } = upstream;
    if (ahead === 0 && behind === 0) return gt`Same as ${{ name }}`;
    if (behind === 0) return gt`${{ ahead }} ahead of ${{ name }}`;
    if (ahead === 0) return gt`${{ behind }} behind ${{ name }}`;
    return gt`${{ ahead }} ahead, ${{ behind }} behind ${{ name }}`;
  })();
  return (
    <div className="flex min-w-0 items-center gap-3 text-sm">
      <p className="flex min-w-0 items-center gap-1.5">
        <GitBranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="sr-only">{gt`Branch`}</span>
        <BranchName name={branch} />
      </p>
      {upstream === null ? (
        <span className="shrink-0 text-muted-foreground">{position}</span>
      ) : (
        <SharedTooltipTrigger
          label={gt`Counted from what this machine already fetched.`}
          render={
            <span
              // The tooltip has to be within reach of a keyboard.
              tabIndex={0}
              className="shrink-0 rounded-sm text-muted-foreground tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          {position}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}
