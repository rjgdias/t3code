import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { part, plural, T, useGT } from "gt-react";
import { EllipsisIcon, EyeOffIcon, FolderPlusIcon } from "lucide-react";
import { useId, useState } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useOpenJobs } from "../../state/maestro";
import { textDirection } from "../../textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarGroup } from "../ui/sidebar";
import { useSidebarProjectsState } from "./sidebarExtras";
import { SidebarLine, SidebarLineCount } from "./SidebarLine";

const SHOWN = 5;

/** The projects by name. One click leaves only its threads in the list, and another brings all back. */
export function SidebarProjects(props: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly scopeKeys: ReadonlyArray<string>;
  readonly onScope: (keys: ReadonlyArray<string>) => void;
  readonly onAddProject: () => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const listId = useId();
  const [state, setState] = useSidebarProjectsState();
  const [all, setAll] = useState(false);
  const jobs = useOpenJobs();
  const { groups, scopeKeys } = props;
  // With one project there is nothing to choose between.
  if (state === "hidden" || groups.length < 2) return null;
  const isFolded = state === "folded";
  const shown = all
    ? groups
    : groups.filter(({ projectKey }, index) => index < SHOWN || scopeKeys.includes(projectKey));
  const more = groups.length - shown.length;
  return (
    <SidebarGroup role="region" aria-labelledby={headingId} data-testid="sidebar-projects">
      <div className="flex items-center">
        <div id={headingId} className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={!isFolded}
            aria-controls={isFolded ? undefined : listId}
            onClick={() => setState(isFolded ? "open" : "folded")}
          >
            <T>Projects</T>
          </CollapsibleSectionHeader>
        </div>
        <Menu>
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Projects' options`} />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={props.onAddProject}>
              <FolderPlusIcon />
              <T>Add project</T>
            </MenuItem>
            <MenuItem onClick={() => setState("hidden")}>
              <EyeOffIcon />
              <T>Hide from the sidebar</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {isFolded ? null : (
        <>
          <ul id={listId} className="m-0 flex flex-col p-0">
            {shown.map((group) => {
              const isChosen = scopeKeys.includes(group.projectKey);
              const count = jobs.filter(({ job }) =>
                group.memberProjectRefs.some(({ projectId }) => projectId === job.projectId),
              ).length;
              return (
                <li key={group.projectKey} className="list-none">
                  <SidebarLine
                    icon={
                      <ProjectFavicon
                        project={group}
                        fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                        className="size-4"
                      />
                    }
                    isActive={isChosen}
                    aria-pressed={isChosen}
                    onClick={() =>
                      props.onScope(isChosen && scopeKeys.length === 1 ? [] : [group.projectKey])
                    }
                    end={
                      count === 0 ? null : (
                        <SidebarLineCount
                          count={count}
                          label={gt`${plural({ count }, { one: part`${{ count }} open job`, other: part`${{ count }} open jobs` })}`}
                        />
                      )
                    }
                  >
                    <span dir={textDirection(group.displayName)}>{group.displayName}</span>
                  </SidebarLine>
                </li>
              );
            })}
          </ul>
          {more > 0 || (all && groups.length > SHOWN) ? (
            <div>
              <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
                {all ? <T>Show less</T> : gt`See ${{ count: more }} more`}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SidebarGroup>
  );
}
