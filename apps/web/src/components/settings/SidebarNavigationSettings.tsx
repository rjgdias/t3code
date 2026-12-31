import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import { type Msg, msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  BrainIcon,
  CalendarCheckIcon,
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  CodeIcon,
  CrownIcon,
  ImagesIcon,
  MessagesSquareIcon,
  NetworkIcon,
} from "lucide-react";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  SECTIONED_NAVIGATION_ENTRIES,
  SIDEBAR_NAVIGATION_LABELS,
} from "../sidebar/navigationEntries";
import { useSidebarSectioned } from "../sidebar/sidebarSections";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  type TeammatesView,
  useProjectRulesSectionState,
  useSidebarProjectsState,
  useTeammatesView,
} from "../sidebar/sidebarExtras";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const NAVIGATION_ENTRY_ICONS = {
  central: CrownIcon,
  scheduledTasks: CalendarCheckIcon,
  code: CodeIcon,
  conversations: MessagesSquareIcon,
  images: ImagesIcon,
  pullRequests: PullRequestGlyph.pullRequest,
  issues: IssueGlyph.issue,
  secondBrain: BrainIcon,
  canvas: NetworkIcon,
  usage: ChartNoAxesColumnIcon,
} as const;

export function SidebarNavigationSettings() {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const setting = useSearchableSetting();
  const [hidden, setHidden] = useHiddenNavigationEntries();
  const entries = useSidebarSectioned()
    ? SECTIONED_NAVIGATION_ENTRIES
    : OPTIONAL_NAVIGATION_ENTRIES;
  const visible = entries.filter((entry) => !hidden.includes(entry));
  const summary =
    visible.length > 0
      ? new Intl.ListFormat(locale, { type: "conjunction", style: "narrow" }).format(
          visible.map((entry) => m(SIDEBAR_NAVIGATION_LABELS[entry])),
        )
      : gt`None`;
  return (
    <SettingsRow
      {...setting("navigation-entries")}
      devicePreference
      description={
        <T>
          Choose which links appear in the sidebar. Settings always stays visible. Saved on this
          device.
        </T>
      }
      resetAction={
        hidden.length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Show all navigation entries`}
            onClick={() => setHidden([])}
          />
        ) : null
      }
      control={
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-between sm:w-auto sm:max-w-80"
                aria-label={gt`Navigation entries: ${{ views: summary }}`}
              />
            }
          >
            <span className="truncate">{summary}</span>
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            {entries.map((entry) => {
              const Icon = NAVIGATION_ENTRY_ICONS[entry];
              const label = m(SIDEBAR_NAVIGATION_LABELS[entry]);
              return (
                <MenuCheckboxItem
                  key={entry}
                  indicatorPlacement="end"
                  checked={!hidden.includes(entry)}
                  onCheckedChange={(checked) =>
                    setHidden((current) =>
                      checked ? current.filter((value) => value !== entry) : [...current, entry],
                    )
                  }
                >
                  <span className="flex items-center gap-2">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{label}</span>
                  </span>
                </MenuCheckboxItem>
              );
            })}
          </MenuPopup>
        </Menu>
      }
    />
  );
}

const TEAMMATES_VIEW_LABELS: Readonly<Record<TeammatesView, string | Msg>> = {
  rows: msg({ context: "how the sidebar shows teammates" })`List`,
  faces: msg({ context: "how the sidebar shows teammates" })`Faces`,
};

export function SidebarTeammatesSettings() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const [view, setView] = useTeammatesView();
  const [rules, setRules] = useProjectRulesSectionState();
  const [projects, setProjects] = useSidebarProjectsState();
  return (
    <>
      <SettingsRow
        {...setting("sidebar-teammates-view")}
        devicePreference
        description={<T>A line per teammate that says what each one is doing, or only faces.</T>}
        resetAction={
          view === "rows" ? null : (
            <SettingResetButton
              ariaLabel={gt`Show teammates as a list`}
              onClick={() => setView("rows")}
            />
          )
        }
        control={
          <Select value={view} onValueChange={(next) => next !== null && setView(next)}>
            <SelectTrigger size="sm" aria-label={gt`Teammates in the sidebar`}>
              <SelectValue>{m(TEAMMATES_VIEW_LABELS[view])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(["rows", "faces"] as const).map((one) => (
                <SelectItem key={one} value={one}>
                  {m(TEAMMATES_VIEW_LABELS[one])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("sidebar-projects")}
        devicePreference
        description={<T>Shows your projects by name. Select one to see only its threads.</T>}
        control={
          <Switch
            checked={projects !== "hidden"}
            onCheckedChange={(checked) => setProjects(checked ? "open" : "hidden")}
            aria-label={gt`Projects in the sidebar`}
          />
        }
      />
      <SettingsRow
        {...setting("sidebar-project-rules")}
        devicePreference
        description={<T>Shows the rules of the open project, in environments with a Maestro.</T>}
        control={
          <Switch
            checked={rules !== "hidden"}
            onCheckedChange={(checked) => setRules(checked ? "open" : "hidden")}
            aria-label={gt`Project rules in the sidebar`}
          />
        }
      />
    </>
  );
}
