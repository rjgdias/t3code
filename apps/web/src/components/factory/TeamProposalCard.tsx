import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { changedExcerpts, changedSince, orderedItems } from "@t3tools/client-runtime/team-proposal";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  isTeamProposalOpen,
  type TeamProposal,
  type TeamProposalItem,
  type TeamProposalValues,
} from "@t3tools/contracts/teamProposal";
import {
  TEAMMATE_JOB_MAX_BYTES,
  TEAMMATE_NAME_MAX_LENGTH,
  teammateJobBytes,
} from "@t3tools/contracts/teammate";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { useFactoryActions } from "../../state/factory";
import { useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { followAnswer } from "../chat/useMaestroActions";
import { NoteDiff } from "../secondBrain/NoteDiff";
import { NotConnected } from "../teammates/NotConnected";
import { TeamGuideDialog } from "../teammates/TeamGuideDialog";
import { TeammateFace } from "../teammates/TeammateFace";
import {
  TeammateModelField,
  TeammatePermissionField,
  useTeammateSetup,
} from "../teammates/TeammateSetupFields";
import { useTeammateActions } from "../teammates/useTeammateActions";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { LOOKS } from "./factoryText";

interface Edit {
  readonly after: TeamProposalValues;
  readonly runtimeMode?: RuntimeMode;
}

const LONG_TEXT = 140;

const nameOf = (item: TeamProposalItem) =>
  item.kind === "create" || item.kind === "set_lead" ? item.after.name : item.person.name;

/** What the Maestro wants to change in a team. Only the person's click applies any of it. */
export function TeamProposalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: TeamProposal;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const titleId = useId();
  const { environmentId, proposal } = props;
  const actions = useFactoryActions(environmentId);
  const { openConversation } = useTeammateActions();
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const project = useProject(scopeProjectRef(environmentId, proposal.projectId));
  const entries = useTeammates().filter((entry) => entry.environmentId === environmentId);
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [edits, setEdits] = useState<ReadonlyMap<string, Edit>>(new Map());
  const [confirms, setConfirms] = useState(false);
  const [showsGuide, setShowsGuide] = useState(false);
  const items = orderedItems(proposal);
  const chosen = items.filter(({ id }) => !dropped.has(id));
  const isOpen = isTeamProposalOpen(proposal);
  const changed =
    proposal.status === "pending" || proposal.status === "stale"
      ? changedSince(
          { projectId: proposal.projectId, items: proposal.status === "stale" ? items : chosen },
          entries.map(({ teammate }) => teammate),
        )
      : [];
  const isStale = proposal.status === "stale" || changed.length > 0;
  const canChange = isOpen && proposal.status === "pending" && !isStale && actions.canOperate;
  const removals = chosen.filter(({ kind }) => kind === "remove");
  const isComplete = [...edits.values()].every(
    ({ after }) =>
      after.name.trim() !== "" &&
      after.job.trim() !== "" &&
      teammateJobBytes(after.job.trim()) <= TEAMMATE_JOB_MAX_BYTES,
  );
  const count = chosen.length;
  const { projectTitle } = proposal;

  const apply = () =>
    actions.decideProposal({
      id: proposal.id,
      action: "apply",
      itemIds: chosen.map(({ id }) => id),
      edits: chosen.flatMap(({ id }) => {
        const edit = edits.get(id);
        return edit === undefined
          ? []
          : [
              {
                itemId: id,
                after: {
                  ...edit.after,
                  name: edit.after.name.trim(),
                  job: edit.after.job.trim(),
                },
                ...(edit.runtimeMode === undefined ? {} : { runtimeMode: edit.runtimeMode }),
              },
            ];
      }),
      confirmedRemovals: removals.map(({ id }) => id),
    });
  const refuse = () =>
    actions.decideProposal({
      id: proposal.id,
      action: "refuse",
      itemIds: [],
      edits: [],
      confirmedRemovals: [],
    });
  const askAgain = () => {
    const maestro = entries.find(({ teammate }) => teammate.mainThreadId === proposal.threadId);
    if (maestro === undefined) return;
    const thread = scopeThreadRef(environmentId, proposal.threadId);
    const before = useComposerDraftStore.getState().getComposerDraft(thread)?.prompt.trim() ?? "";
    const text = gt`The team of ${{ project: projectTitle }} changed. Look at it again and make a new proposal.`;
    setPrompt(thread, [before, text].filter(Boolean).join("\n\n"));
    void openConversation(maestro);
  };

  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "@container/proposal overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.embedded ? "rounded-b-xl" : "rounded-xl border",
      )}
    >
      <header
        className={
          // The row it opens under says the same.
          props.embedded && proposal.status === "pending"
            ? "sr-only"
            : "flex flex-wrap items-center gap-x-2 px-3.5 py-2.5"
        }
      >
        <h3
          id={titleId}
          dir={textDirection(projectTitle)}
          className="text-sm font-semibold wrap-anywhere"
        >
          {gt`Changes to the team of ${{ project: projectTitle }}`}
        </h3>
        <span className="text-xs text-muted-foreground">
          {proposal.status === "applied" ? (
            <T>You accepted</T>
          ) : proposal.status === "partial" ? (
            <T>Part of it could not be applied</T>
          ) : proposal.status === "refused" ? (
            <T>You refused</T>
          ) : proposal.status === "applying" ? (
            <T>Applying…</T>
          ) : null}
        </span>
      </header>
      {isStale ? (
        <p role="status" className="border-t px-3.5 py-2.5 text-sm text-warning-foreground">
          {changed.length > 0
            ? gt`Changed after this proposal: ${{ names: formatConjunctionList(changed, locale, m) }}. Nothing was changed by it.`
            : gt`The team changed after this proposal. Nothing was changed by it.`}
        </p>
      ) : null}
      <ul>
        {items.map((item) => (
          <Item
            key={item.id}
            environmentId={environmentId}
            project={project}
            item={item}
            edit={edits.get(item.id)}
            included={!dropped.has(item.id)}
            canChange={canChange}
            disabled={actions.disabled}
            onInclude={(included) =>
              setDropped((current) => {
                const next = new Set(current);
                if (included) next.delete(item.id);
                else next.add(item.id);
                return next;
              })
            }
            onEdit={(edit) =>
              setEdits((current) => {
                const next = new Map(current);
                if (edit === null) next.delete(item.id);
                else next.set(item.id, edit);
                return next;
              })
            }
          />
        ))}
      </ul>
      <footer className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
        {canChange ? (
          <Button
            size="sm"
            disabled={actions.disabled || count === 0 || !isComplete}
            onClick={(event) => {
              if (removals.length > 0) setConfirms(true);
              else void followAnswer(event.currentTarget, apply());
            }}
          >
            {gt`${plural({ count }, { one: part`Apply ${{ count }} change`, other: part`Apply ${{ count }} changes` })}`}
          </Button>
        ) : null}
        {isStale && actions.canOperate ? (
          <Button size="sm" disabled={actions.disabled} onClick={askAgain}>
            <T>Ask for another proposal</T>
          </Button>
        ) : null}
        {proposal.status === "pending" && actions.canOperate ? (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.disabled}
            onClick={(event) => void followAnswer(event.currentTarget, refuse())}
          >
            <T context="button, says no to a proposal">Refuse</T>
          </Button>
        ) : null}
        {actions.connected ? null : <NotConnected />}
        <span className="ms-auto">
          <Button size="xs" variant="ghost-muted" onClick={() => setShowsGuide(true)}>
            <BookOpenIcon />
            <T>How to build a good team</T>
          </Button>
        </span>
      </footer>
      {showsGuide ? <TeamGuideDialog onClose={() => setShowsGuide(false)} /> : null}
      {confirms ? (
        <AlertDialog open onOpenChange={(open) => !open && setConfirms(false)}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle className="wrap-anywhere">
                {gt`Remove ${{ names: formatConjunctionList(removals.map(nameOf), locale, m) }}?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  Their conversations stay, without an owner. Their routines stop. This cannot be
                  undone.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button size="sm" variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                size="sm"
                variant="destructive"
                disabled={actions.disabled}
                onClick={() => {
                  setConfirms(false);
                  void apply();
                }}
              >
                <T>Remove and apply</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </section>
  );
}

function Item(props: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject | null;
  readonly item: TeamProposalItem;
  readonly edit: Edit | undefined;
  readonly included: boolean;
  readonly canChange: boolean;
  readonly disabled: boolean;
  readonly onInclude: (included: boolean) => void;
  readonly onEdit: (edit: Edit | null) => void;
}) {
  const gt = useGT();
  const detailId = useId();
  const [editing, setEditing] = useState(false);
  const { item, edit, project, canChange } = props;
  const name = item.kind === "create" ? (edit?.after.name ?? item.after.name) : nameOf(item);
  const title =
    item.kind === "create"
      ? gt`Create ${{ name }}`
      : item.kind === "edit"
        ? gt`Change ${{ name }}`
        : item.kind === "remove"
          ? gt`Remove ${{ name }}`
          : gt`Make ${{ name }} the lead`;
  const look = item.kind === "create" ? item : item.kind === "set_lead" ? item.after : item.person;
  const canEdit = canChange && project !== null && props.included;
  const isEditing = editing && canEdit && (item.kind === "create" || item.kind === "edit");
  return (
    <li
      className={cn(
        "flex list-none items-start gap-2.5 border-t px-3.5 py-3",
        !props.included && "text-muted-foreground",
      )}
    >
      {canChange ? (
        <span className="flex h-5.5 items-center">
          <Checkbox
            checked={props.included}
            disabled={props.disabled}
            aria-label={title}
            onCheckedChange={(checked) => props.onInclude(checked === true)}
          />
        </span>
      ) : null}
      <TeammateFace face={look.face} color={look.color} className="size-5.5" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-32 flex-1 text-sm font-semibold wrap-anywhere">{title}</p>
          <Outcome item={item} />
          {canEdit && (item.kind === "create" || item.kind === "edit") ? (
            <Button
              size="xs"
              variant="outline"
              aria-expanded={isEditing}
              aria-controls={isEditing ? detailId : undefined}
              aria-label={isEditing ? gt`Stop editing ${{ name }}` : gt`Edit ${{ name }}`}
              onClick={() => setEditing(!isEditing)}
            >
              {isEditing ? <T context="button, ends the editing of an item">Done</T> : <T>Edit</T>}
            </Button>
          ) : null}
        </div>
        {item.reason === "" ? null : (
          <p dir={textDirection(item.reason)} className="text-xs wrap-anywhere">
            {item.reason}
          </p>
        )}
        {isEditing ? (
          <div id={detailId}>
            <EditFields
              project={project}
              item={item}
              edit={edit}
              disabled={props.disabled}
              onEdit={props.onEdit}
            />
          </div>
        ) : (
          <Changes project={project} item={item} edit={edit} />
        )}
      </div>
    </li>
  );
}

function Outcome({ item }: { readonly item: TeamProposalItem }) {
  if (item.outcome === undefined) return null;
  const look =
    item.outcome === "applied"
      ? LOOKS.passed
      : item.outcome === "failed"
        ? LOOKS.failed
        : LOOKS.idle;
  return (
    <span className={cn("flex items-start gap-1.5 text-xs", look.color)}>
      <look.icon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="wrap-anywhere">
        {item.outcome === "applied" ? (
          <T>Applied</T>
        ) : item.outcome === "dropped" ? (
          <T>Left out</T>
        ) : (
          (item.error ?? <T>Could not be applied</T>)
        )}
      </span>
    </span>
  );
}

function Changes(props: {
  readonly project: EnvironmentProject | null;
  readonly item: TeamProposalItem;
  readonly edit: Edit | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { project, item, edit } = props;
  if (item.kind === "remove") {
    const { routines } = item;
    return (
      <p className="text-xs text-destructive-foreground">
        {routines === 0
          ? gt`The conversation is left without an owner.`
          : gt`${plural({ count: routines }, { one: part`The conversation is left without an owner, and ${{ count: routines }} routine stops.`, other: part`The conversation is left without an owner, and ${{ count: routines }} routines stop.` })}`}
      </p>
    );
  }
  if (item.kind === "set_lead") {
    return (
      <Comparison
        rows={[
          {
            label: gt`Lead`,
            before: item.before?.name ?? gt({ context: "nobody leads the team" })`Nobody`,
            after: item.after.name,
          },
        ]}
      />
    );
  }
  const after = edit?.after ?? item.after;
  const model = ({ modelSelection }: TeamProposalValues) =>
    project === null ? (
      modelSelection.model
    ) : (
      <ModelName project={project} values={{ modelSelection }} />
    );
  if (item.kind === "create") {
    const mode = runtimeModeConfig[edit?.runtimeMode ?? item.runtimeMode];
    return (
      <div className="space-y-2">
        <Comparison
          rows={[
            { label: gt`Job`, before: null, after: after.job },
            ...(item.role === "gatekeeper"
              ? []
              : [{ label: gt`Model`, before: null, after: model(after) }]),
          ]}
        />
        {item.role === "gatekeeper" ? (
          <p className="text-xs text-muted-foreground">
            <T>Uses no model. It stays off until you set it up.</T>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {gt`Permission: ${{ mode: m(mode.label) }}. Only you change that.`}
          </p>
        )}
      </div>
    );
  }
  const { before } = item;
  return (
    <Comparison
      rows={[
        ...(before.name === after.name
          ? []
          : [{ label: gt`Name`, before: before.name, after: after.name }]),
        ...(before.job === after.job
          ? []
          : [{ label: gt`Job`, before: before.job, after: after.job }]),
        ...(before.modelSelection.instanceId === after.modelSelection.instanceId &&
        before.modelSelection.model === after.modelSelection.model
          ? []
          : [{ label: gt`Model`, before: model(before), after: model(after) }]),
      ]}
    />
  );
}

function ModelName(props: {
  readonly project: EnvironmentProject;
  readonly values: Pick<TeamProposalValues, "modelSelection">;
}) {
  const { modelSelection } = props.values;
  const instance = useTeammateSetup(props.project).instanceOf(modelSelection);
  const name =
    instance?.models.find(({ slug }) => slug === modelSelection.model)?.name ??
    modelSelection.model;
  return [instance?.displayName, name].filter(Boolean).join(" · ");
}

/** Before next to after, or below it where it is too narrow. A long text opens as a comparison. */
function Comparison(props: {
  readonly rows: ReadonlyArray<{
    readonly label: string;
    /** Null for something new. */
    readonly before: ReactNode;
    readonly after: ReactNode;
  }>;
}) {
  return (
    <dl className="space-y-2 text-xs">
      {props.rows.map((row) => (
        <ComparisonRow key={row.label} {...row} />
      ))}
    </dl>
  );
}

function ComparisonRow(props: {
  readonly label: string;
  readonly before: ReactNode;
  readonly after: ReactNode;
}) {
  const gt = useGT();
  const [whole, setWhole] = useState(false);
  const { label, before, after } = props;
  const isLong = [before, after].some(
    (text) => typeof text === "string" && (text.length > LONG_TEXT || text.includes("\n")),
  );
  const canCompare = typeof before === "string" && typeof after === "string";
  const [shownBefore, shownAfter] =
    canCompare && isLong ? changedExcerpts(before, after) : [before, after];
  const cell = (text: ReactNode, className?: string) => (
    <span
      dir={typeof text === "string" ? textDirection(text) : undefined}
      className={cn(
        "block wrap-anywhere",
        isLong && (whole ? "max-h-72 overflow-y-auto whitespace-pre-wrap" : "line-clamp-2"),
        className,
      )}
    >
      {text}
    </span>
  );
  return (
    <div className="gap-x-3 gap-y-0.5 @min-[36rem]/proposal:grid @min-[36rem]/proposal:grid-cols-[5rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 space-y-1">
        {whole && canCompare ? (
          <div className="flex h-72 flex-col overflow-hidden rounded-md border">
            <NoteDiff path={label} before={before} after={after} />
          </div>
        ) : (
          <div
            className={cn(
              "gap-3",
              before !== null && "@min-[36rem]/proposal:grid @min-[36rem]/proposal:grid-cols-2",
            )}
          >
            {before === null ? null : (
              <div className="min-w-0">
                <span className="text-muted-foreground">
                  <T context="a value as it is now, next to the proposed one">Before</T>
                </span>
                {cell(shownBefore, "text-muted-foreground")}
              </div>
            )}
            <div className="min-w-0">
              {before === null ? null : (
                <span className="text-muted-foreground">
                  <T context="a value as it would be, next to the one now">After</T>
                </span>
              )}
              {cell(shownAfter)}
            </div>
          </div>
        )}
        {isLong ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="-ms-2"
            aria-expanded={whole}
            aria-label={
              whole ? gt`Show less of ${{ label }}` : gt`See the whole text of ${{ label }}`
            }
            onClick={() => setWhole(!whole)}
          >
            {whole ? <T>Show less</T> : <T>See the whole text</T>}
          </Button>
        ) : null}
      </dd>
    </div>
  );
}

function EditFields(props: {
  readonly project: EnvironmentProject;
  readonly item: Extract<TeamProposalItem, { kind: "create" | "edit" }>;
  readonly edit: Edit | undefined;
  readonly disabled: boolean;
  readonly onEdit: (edit: Edit | null) => void;
}) {
  const id = useId();
  const { item, disabled } = props;
  const setup = useTeammateSetup(props.project);
  const edit = props.edit ?? { after: item.after };
  const { after } = edit;
  const usesModel = item.kind === "edit" || item.role !== "gatekeeper";
  const tooLong = teammateJobBytes(after.job.trim()) > TEAMMATE_JOB_MAX_BYTES;
  const wantedMode = item.kind === "create" ? (edit.runtimeMode ?? item.runtimeMode) : null;
  const change = (next: Partial<TeamProposalValues>) =>
    props.onEdit({ ...edit, after: { ...after, ...next } });
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-name`}>
          <T>Name</T>
        </Label>
        <Input
          id={`${id}-name`}
          disabled={disabled}
          value={after.name}
          maxLength={TEAMMATE_NAME_MAX_LENGTH}
          dir={textDirection(after.name)}
          onChange={(event) => change({ name: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-job`}>
          <T>Job</T>
        </Label>
        <Textarea
          id={`${id}-job`}
          rows={6}
          disabled={disabled}
          value={after.job}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? `${id}-job-hint` : undefined}
          onChange={(event) => change({ job: event.target.value })}
        />
        {tooLong ? (
          <p id={`${id}-job-hint`} className="text-xs text-destructive-foreground">
            <T>This job is too long. Shorten it to save.</T>
          </p>
        ) : null}
      </div>
      {usesModel ? (
        <TeammateModelField
          setup={setup}
          modelSelection={after.modelSelection}
          disabled={disabled}
          onChange={(modelSelection) => change({ modelSelection })}
        />
      ) : null}
      {usesModel && wantedMode !== null ? (
        <TeammatePermissionField
          setup={setup}
          modelSelection={after.modelSelection}
          wanted={wantedMode}
          runtimeMode={setup.permissionFor(after.modelSelection, wantedMode).mode}
          disabled={disabled}
          onChange={(runtimeMode) => props.onEdit({ ...edit, runtimeMode })}
        />
      ) : null}
      {props.edit === undefined ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => props.onEdit(null)}
        >
          <T>Back to what was proposed</T>
        </Button>
      )}
    </div>
  );
}
