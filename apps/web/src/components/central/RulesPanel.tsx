import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_RULE_FILES,
  PROJECT_RULE_KINDS,
  PROJECT_RULE_TITLES,
  type ProjectRuleKind,
  type ProjectRuleNote,
  type ProjectRulesState,
} from "@t3tools/contracts/projectRules";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  FileTextIcon,
  MessageCircleQuestionIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { useProjectRules, useProjectRulesActions } from "../../state/projectRules";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SuggestionReview } from "../secondBrain/SuggestionReview";
import { NotConnected } from "../teammates/NotConnected";
import { useModelText } from "../teammates/useModelText";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { PROJECT_RULE_DESCRIPTIONS, PROJECT_RULE_LABELS } from "./projectRulesText";
import { RulesQuestionCard } from "./RulesQuestionCard";
import { TryRuleButton, useSuggestionTrial } from "./suggestionTrial";

const QUESTIONS_STEP = 5;

const isEmptyNote = ({ updatedAt, excluded }: ProjectRuleNote) =>
  updatedAt === null && excluded === undefined;

type Actions = ReturnType<typeof useProjectRulesActions>;

/** The rules of one project, which its teammates read before they ask. */
export function RulesPanel(props: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly project: EnvironmentProject;
  readonly onProject: (id: ProjectId) => void;
  readonly openKind: ProjectRuleKind | null;
  readonly onOpenKind: (kind: ProjectRuleKind | null) => void;
  /** The project's planner, or else the Maestro. */
  readonly interviewer: TeammateEntry | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const folderId = useId();
  const { project, projects, openKind } = props;
  const { environmentId } = project;
  const { readable, rules, questions, loaded, error, storageProblem } = useProjectRules(
    environmentId,
    project.id,
  );
  const actions = useProjectRulesActions(environmentId);
  const [limit, setLimit] = useState(0);
  const answered = questions
    .filter(({ projectId, status }) => projectId === project.id && status === "answered")
    .toReversed();
  const mustChoose = rules !== null && rules.folder === null && rules.folderChoices.length > 0;
  return (
    <div className="space-y-3 pt-3">
      {projects.length > 1 ? (
        <Select
          value={project.id}
          onValueChange={(id) => {
            if (id !== null) props.onProject(id);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Project`}>
            <SelectValue dir={textDirection(project.title)}>{project.title}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {projects.map(({ id, title }) => (
              <SelectItem key={id} value={id} label={title}>
                <span className="block truncate" dir={textDirection(title)}>
                  {title}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <h3 className="text-base font-semibold wrap-anywhere">{project.title}</h3>
      )}
      <p className="text-sm text-muted-foreground">
        <T>
          Teammates read these before they ask you. They are notes in your Second Brain, and nothing
          changes in them without your yes.
        </T>
      </p>
      {storageProblem === null ? null : (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-warning-foreground">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <T>The file that keeps the questions is damaged. The rules themselves are fine.</T>
        </p>
      )}
      {!readable ? (
        <p className="text-sm text-muted-foreground">
          <T>Rules need a newer T3 Code on this environment and permission to read its notes.</T>
        </p>
      ) : !loaded ? (
        <p role="status" className="text-sm text-muted-foreground">
          {error ?? <T>Loading…</T>}
        </p>
      ) : rules === null ? (
        <p className="text-sm text-muted-foreground">
          <T>The notes folder cannot be read right now. Check it in the Second Brain.</T>
        </p>
      ) : (
        <>
          {rules.folderChoices.length === 0 ? null : (
            <div
              role="group"
              aria-labelledby={folderId}
              className="space-y-2 rounded-lg border p-3 text-sm"
            >
              <p id={folderId} className="wrap-anywhere">
                {rules.folder === null
                  ? gt`There is already a folder named ${{ folder: rules.folderChoices[0]! }}. Is it for this project?`
                  : gt`There are no rules in ${{ folder: rules.folder }}. If you renamed the folder, choose it again.`}
              </p>
              <div className="flex flex-wrap gap-2">
                {rules.folderChoices.map((folder) => (
                  <Button
                    key={folder}
                    size="sm"
                    variant={mustChoose ? "default" : "outline"}
                    disabled={actions.disabled || !actions.canWrite}
                    onClick={() => void actions.setFolder({ projectId: project.id, folder })}
                  >
                    {mustChoose ? <T>Use this folder</T> : gt`Use ${{ folder }}`}
                  </Button>
                ))}
                {mustChoose ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actions.disabled || !actions.canWrite}
                    onClick={() => void actions.setFolder({ projectId: project.id, folder: null })}
                  >
                    <T>Make another one</T>
                  </Button>
                ) : null}
              </div>
            </div>
          )}
          {props.interviewer === null || mustChoose || !actions.canOperate ? null : (
            <Interview
              key={project.id}
              project={project}
              interviewer={props.interviewer}
              actions={actions}
              hasEmpty={rules.notes.some(isEmptyNote)}
            />
          )}
          <ul className="divide-y border-y">
            {rules.notes.map((note) => (
              <RuleRow
                key={`${project.id}:${note.kind}`}
                project={project}
                rules={rules}
                note={note}
                actions={actions}
                mustChoose={mustChoose}
                expanded={openKind === note.kind}
                status={
                  note.suggestionId !== null
                    ? { text: gt`Suggestion waiting`, color: "text-warning-foreground" }
                    : note.excluded === "secret"
                      ? {
                          text: gt`Not used: holds a password or key`,
                          color: "text-warning-foreground",
                        }
                      : note.excluded === "unreadable"
                        ? { text: gt`Could not be read`, color: "text-warning-foreground" }
                        : note.updatedAt === null
                          ? {
                              text: gt({ context: "a note without rules" })`Empty`,
                              color: "text-muted-foreground",
                            }
                          : {
                              text: gt`Updated ${{ time: formatRelativeTimeLabel(note.updatedAt, m) }}`,
                              color: "text-muted-foreground",
                            }
                }
                onToggle={() => props.onOpenKind(openKind === note.kind ? null : note.kind)}
              />
            ))}
          </ul>
          {actions.connected ? null : <NotConnected />}
          {answered.length === 0 ? null : (
            <section className="space-y-2">
              <Button
                size="sm"
                variant="ghost-muted"
                aria-expanded={limit > 0}
                onClick={() => setLimit(limit > 0 ? 0 : QUESTIONS_STEP)}
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("rtl:-scale-x-100", limit > 0 && "rotate-90")}
                />
                {gt`Answered questions (${{ count: answered.length }})`}
              </Button>
              {answered.slice(0, limit).map((question) => (
                <RulesQuestionCard
                  key={question.id}
                  environmentId={environmentId}
                  question={question}
                />
              ))}
              {limit > 0 && answered.length > limit ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => setLimit(limit + QUESTIONS_STEP)}
                >
                  {gt`See ${{ count: answered.length - limit }} more`}
                </Button>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function RuleRow(props: {
  readonly project: EnvironmentProject;
  readonly rules: ProjectRulesState;
  readonly note: ProjectRuleNote;
  readonly actions: Actions;
  readonly mustChoose: boolean;
  readonly expanded: boolean;
  readonly status: { readonly text: string; readonly color: string };
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const panelId = useId();
  const { project, rules, note, actions, status, expanded } = props;
  const { environmentId } = project;
  const create = useAtomCommand(secondBrainEnvironment.create, { reportFailure: false });
  const isEmpty = isEmptyNote(note);
  const trialAction = useSuggestionTrial(
    environmentId,
    note.kind === "principles" ? note.suggestionId : null,
    project.id,
  );

  const openNote = (path: string, edit: boolean) =>
    navigate({
      to: "/second-brain",
      search: { env: environmentId, note: path, ...(edit ? { edit } : {}) },
    });
  const writeByHand = async () => {
    const folder =
      rules.folder ??
      (await actions.setFolder({ projectId: project.id, folder: null }))?.folder ??
      null;
    if (folder === null) return;
    const path = `${folder}/${PROJECT_RULE_FILES[note.kind]}`;
    const result = await create({
      environmentId,
      input: { path, contents: `# ${PROJECT_RULE_TITLES[note.kind]}: ${project.title}\n\n` },
    });
    if (result._tag === "Success") {
      await openNote(path, true);
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not create the note`,
        description: atomCommandFailureMessage(result, m),
      }),
    );
  };
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={props.onToggle}
        className="flex min-h-14 w-full cursor-pointer items-center gap-2.5 rounded-md py-2 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold">{m(PROJECT_RULE_LABELS[note.kind])}</span>
            <span className={cn("ms-auto text-xs", status.color)}>{status.text}</span>
          </span>
          <span className="block text-xs text-muted-foreground">
            {m(PROJECT_RULE_DESCRIPTIONS[note.kind])}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground rtl:-scale-x-100",
            expanded && "rotate-90",
          )}
        />
      </button>
      {!expanded ? null : (
        <div id={panelId} className="pb-3">
          {note.suggestionId !== null ? (
            <div className="flex h-[min(34rem,75dvh)] flex-col overflow-hidden rounded-lg border">
              <SuggestionReview
                key={note.suggestionId}
                environmentId={environmentId}
                id={note.suggestionId}
                connected={actions.connected}
                embedded
                trial={trialAction}
                onApproved={props.onToggle}
                onClosed={props.onToggle}
              />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 ps-6.5">
              {isEmpty ? (
                actions.canWrite && !props.mustChoose ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actions.disabled}
                    onClick={() => void writeByHand()}
                  >
                    <T>Write it yourself</T>
                  </Button>
                ) : null
              ) : note.path === null ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void openNote(note.path!, false)}
                >
                  <T>Open the note</T>
                </Button>
              )}
              {note.kind === "principles" && !props.mustChoose ? (
                <TryRuleButton environmentId={environmentId} projectId={project.id} />
              ) : null}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** One conversation that ends in a suggestion for each of the three notes. */
function Interview(props: {
  readonly project: EnvironmentProject;
  readonly interviewer: TeammateEntry;
  readonly actions: Actions;
  readonly hasEmpty: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { project, interviewer, actions, hasEmpty } = props;
  const model = useModelText(interviewer);
  // A second click asks for the same interview, also when the connection dropped before the reply.
  // The server repeats a refusal for the same id, so a refused one needs another.
  const [requestId, setRequestId] = useState(() => randomUUID());
  const notes = PROJECT_RULE_KINDS.map(
    (kind) => `- ${m(PROJECT_RULE_LABELS[kind])} (${kind}): ${m(PROJECT_RULE_DESCRIPTIONS[kind])}`,
  ).join("\n");
  const text = [
    `${gt`Interview me to write the three notes with the rules of the project ${{ project: project.title }}:`}\n${notes}`,
    gt`Read what is already written first. Then ask one question at a time, the most important one first, until you can write the three notes. Stop earlier if I say it is enough.`,
    gt`At the end, suggest each note with ${{ tool: "t3_project_rules_suggest" }} (projectId ${{ projectId: project.id }}, and the kind in parentheses above), in short sentences and in my language.`,
  ].join("\n\n");
  const start = async () => {
    const result = await actions.startInterview({ projectId: project.id, requestId, text }, () =>
      setRequestId(randomUUID()),
    );
    if (result === null) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: project.environmentId,
        threadId: result.threadId,
      }),
    });
  };
  const { name } = interviewer.teammate;
  return (
    <div className="space-y-1.5">
      <Button
        size="sm"
        variant={hasEmpty ? "default" : "outline"}
        disabled={actions.disabled}
        onClick={() => void start()}
      >
        <MessageCircleQuestionIcon />
        {hasEmpty ? (
          <T>Create rules with an interview</T>
        ) : (
          <T>Change the rules with an interview</T>
        )}
      </Button>
      <p className="text-xs text-muted-foreground">
        {gt`The interview uses the model of ${{ name }}: ${{ model }}`}
      </p>
    </div>
  );
}
