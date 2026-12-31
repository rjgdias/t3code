import { rulesProjectOf } from "@t3tools/client-runtime/central";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { maestroOf } from "@t3tools/client-runtime/maestro";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { PROJECT_RULE_KINDS } from "@t3tools/contracts/projectRules";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon, EyeOffIcon, FileTextIcon } from "lucide-react";
import { useId } from "react";

import { useProject, useQuietThreadShell } from "../../state/entities";
import { useCanReadProjectRules, useProjectRules } from "../../state/projectRules";
import { useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { PROJECT_RULE_LABELS } from "../central/projectRulesText";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { useProjectRulesSectionState } from "./sidebarExtras";

/** The three notes of one project's rules, one click away. They open in the Central. */
export function ProjectRulesSection(props: {
  readonly openThread: ScopedThreadRef | null;
  /** What the thread list is filtered to. It stands in while no thread is open. */
  readonly filtered: ReadonlyArray<{ readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef> }>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const headingId = useId();
  const listId = useId();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [state, setState] = useProjectRulesSectionState();
  const thread = useQuietThreadShell(props.openThread);
  const open = useProject(thread && scopeProjectRef(thread.environmentId, thread.projectId));
  const refs = props.filtered.flatMap(({ memberProjectRefs }) => memberProjectRefs);
  const only = useProject(refs.length === 1 ? refs[0]! : null);
  const project = rulesProjectOf(open, only === null ? [] : [only]);
  // Followed only while the rows show, for their dots.
  const { rules } = useProjectRules(
    project !== null && state === "open" ? project.environmentId : null,
    project?.id ?? null,
  );
  const canRead = useCanReadProjectRules(project?.environmentId ?? null);
  const entries = useTeammates();
  if (
    project === null ||
    project.isScratch === true ||
    state === "hidden" ||
    !canRead ||
    maestroOf(entries, project.environmentId) === null
  ) {
    return null;
  }
  const isFolded = state === "folded";
  return (
    <SidebarGroup role="region" aria-labelledby={headingId} data-testid="sidebar-project-rules">
      <div className="flex items-center">
        <div id={headingId} className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={!isFolded}
            aria-controls={isFolded ? undefined : listId}
            onClick={() => setState(isFolded ? "open" : "folded")}
          >
            <span dir={textDirection(project.title)}>
              {gt`Rules of ${{ project: project.title }}`}
            </span>
          </CollapsibleSectionHeader>
        </div>
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Rules' options`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => setState("hidden")}>
              <EyeOffIcon />
              <T>Hide from the sidebar</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {isFolded ? null : (
        <ul id={listId} className="m-0 flex flex-col p-0">
          {PROJECT_RULE_KINDS.map((kind) => (
            <li key={kind} className="list-none">
              <button
                type="button"
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                  void navigate({
                    to: "/central",
                    search: {
                      environmentId: project.environmentId,
                      panel: "rules",
                      project: project.id,
                      rule: kind,
                    },
                  });
                }}
                className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2 text-start text-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11"
              >
                <FileTextIcon
                  aria-hidden
                  className="mx-0.75 size-4 shrink-0 text-sidebar-muted-foreground"
                />
                {m(PROJECT_RULE_LABELS[kind])}
                {rules?.notes.some((note) => note.kind === kind && note.suggestionId !== null) ? (
                  <span className="ms-auto size-1.5 shrink-0 rounded-full bg-warning">
                    <span className="sr-only">{gt`Suggestion waiting`}</span>
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </SidebarGroup>
  );
}
