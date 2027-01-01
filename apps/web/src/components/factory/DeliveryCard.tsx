import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ProjectQueue } from "@t3tools/client-runtime/factory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  GatekeeperBatch,
  GatekeeperChange,
  GatekeeperDecideInput,
} from "@t3tools/contracts/gatekeeper";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions, useFactoryState } from "../../state/factory";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { followAnswer } from "../chat/useMaestroActions";
import { NotConnected } from "../teammates/NotConnected";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { CheckList } from "./CheckList";
import { FactoryDiffDialog } from "./FactoryDiffDialog";

const cardClass = (embedded: boolean | undefined) =>
  cn(
    "overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    embedded ? "rounded-b-xl" : "rounded-xl border",
  );

/** Exactly what enters the branch, and the only click that lets it in. */
export function DeliveryCard(props: {
  readonly environmentId: EnvironmentId;
  readonly batch: GatekeeperBatch;
  readonly changes: ProjectQueue["changes"];
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const titleId = useId();
  const { environmentId, batch } = props;
  const { branch } = batch;
  const actions = useFactoryActions(environmentId);
  const checkNames = new Map(
    useFactoryState(environmentId)
      ?.configs.find(({ projectId }) => projectId === batch.projectId)
      ?.checks.flatMap(({ command, name }) => (name === undefined ? [] : [[command, name]])),
  );
  const [showsDiff, setShowsDiff] = useState(false);
  const [returns, setReturns] = useState(false);
  const changes = props.changes.filter(({ id }) => batch.changeIds.includes(id));
  const count = batch.changeIds.length;
  const isReady = batch.status === "awaiting-yes";
  const isBlocked = batch.status === "blocked";
  const pushFailed = batch.status === "delivered" && batch.push === "failed";
  const decide = (
    action: GatekeeperDecideInput["action"],
    more: Partial<Pick<GatekeeperDecideInput, "changeIds" | "comment">> = {},
  ) =>
    actions.decideBatch({
      batchId: batch.id,
      commit: batch.commit,
      action,
      changeIds: more.changeIds ?? [],
      comment: more.comment ?? "",
    });
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cardClass(props.embedded)}
    >
      {/* The row it opens under says the same, until it is checked again. */}
      <header
        className={
          props.embedded && (isReady || isBlocked || pushFailed) ? "sr-only" : "px-3.5 py-2.5"
        }
      >
        <h3 id={titleId} className="text-sm font-semibold wrap-anywhere">
          {pushFailed
            ? gt`It entered ${{ branch }}. It could not be sent.`
            : isBlocked
              ? gt`Nothing was merged into ${{ branch }}`
              : isReady
                ? gt`${plural({ count }, { one: part`${{ count }} change ready to enter ${{ branch }}`, other: part`${{ count }} changes ready to enter ${{ branch }}` })}`
                : batch.status === "delivering"
                  ? gt`Merging into ${{ branch }}…`
                  : batch.moved
                    ? gt`${{ branch }} moved. Checking again before asking for your yes.`
                    : gt`Checking what goes into ${{ branch }}`}
        </h3>
      </header>
      {batch.problem === null && !pushFailed ? null : (
        <Problem batch={batch} pushFailed={pushFailed} />
      )}
      {changes.length === 0 ? null : (
        <ul>
          {changes.map((change) => (
            <ChangeRow key={change.id} environmentId={environmentId} change={change} />
          ))}
        </ul>
      )}
      {batch.checks.length > 0 || isReady ? (
        <div className="space-y-1.5 border-t px-3.5 py-2.5">
          <CheckList checks={batch.checks} names={checkNames} />
          {batch.commandFiles.length > 0 ? (
            <p className="text-xs text-warning-foreground">
              <T>Changes a file that decides what these commands really run:</T>{" "}
              <span dir="ltr" className="font-mono wrap-anywhere">
                {batch.commandFiles.join(", ")}
              </span>
            </p>
          ) : null}
        </div>
      ) : null}
      {returns ? (
        <ReturnForm
          changes={changes}
          disabled={actions.disabled}
          onCancel={() => setReturns(false)}
          onSend={async (changeIds, comment, button) => {
            await followAnswer(button, decide("return", { changeIds, comment }));
          }}
        />
      ) : (
        <footer className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
          {isReady && actions.canOperate ? (
            <>
              <Button
                size="sm"
                disabled={actions.disabled}
                onClick={(event) => void followAnswer(event.currentTarget, decide("merge"))}
              >
                {gt`Merge into ${{ branch }}`}
              </Button>
              {batch.remote === null ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actions.disabled}
                  onClick={(event) =>
                    void followAnswer(event.currentTarget, decide("merge-and-push"))
                  }
                >
                  {batch.remote === "github" ? (
                    <T>Merge and send to GitHub</T>
                  ) : (
                    <T>Merge and send</T>
                  )}
                </Button>
              )}
            </>
          ) : null}
          {isBlocked && actions.canOperate ? (
            <Button
              size="sm"
              disabled={actions.disabled}
              onClick={(event) => void followAnswer(event.currentTarget, decide("retry"))}
            >
              <T>Try again</T>
            </Button>
          ) : null}
          {pushFailed && actions.canOperate ? (
            <>
              <Button
                size="sm"
                disabled={actions.disabled}
                onClick={(event) => void followAnswer(event.currentTarget, decide("push-again"))}
              >
                <T>Try to send</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={actions.disabled}
                onClick={(event) => void followAnswer(event.currentTarget, decide("keep-local"))}
              >
                <T>I will send it myself</T>
              </Button>
            </>
          ) : null}
          {batch.commit === null ? null : (
            <Button size="sm" variant="secondary" onClick={() => setShowsDiff(true)}>
              <T>See the code</T>
            </Button>
          )}
          {(isReady || isBlocked) && changes.length > 0 && actions.canOperate ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={actions.disabled}
              onClick={() => setReturns(true)}
            >
              <T>Send back…</T>
            </Button>
          ) : null}
          {actions.connected ? null : <NotConnected />}
        </footer>
      )}
      {showsDiff ? (
        <FactoryDiffDialog
          environmentId={environmentId}
          title={gt`What enters ${{ branch }}`}
          initialView="batch"
          place={null}
          views={[
            {
              key: "batch",
              label: branch,
              input: { kind: "batch", batchId: batch.id },
            },
          ]}
          onClose={() => setShowsDiff(false)}
        />
      ) : null}
    </section>
  );
}

function Problem(props: { readonly batch: GatekeeperBatch; readonly pushFailed: boolean }) {
  const gt = useGT();
  const { problem, branch, pushError } = props.batch;
  const detail = props.pushFailed ? pushError : problem?.detail;
  const hasOutput = problem?.reason === "branch-fails" || problem?.reason === "git";
  return (
    <div className="space-y-1.5 border-t px-3.5 py-2.5 text-sm">
      {problem === null || props.pushFailed ? null : (
        <p className="wrap-anywhere">
          {problem.reason === "branch-fails" ? (
            gt`${{ branch }} already fails on its own. No change was blamed.`
          ) : problem.reason === "unsaved-changes" ? (
            <T>These files have unsaved changes, and merging would touch them:</T>
          ) : problem.reason === "busy" ? (
            <T>
              A merge or another git operation is open in the project's folder. Finish it first.
            </T>
          ) : problem.reason === "unsupported" ? (
            <T>The Gatekeeper cannot deliver in this repository.</T>
          ) : (
            <T>Git could not do it.</T>
          )}
        </p>
      )}
      {problem === null || problem.files.length === 0 ? null : (
        <ul dir="ltr" className="max-h-40 overflow-y-auto font-mono text-xs">
          {problem.files.map((file) => (
            <li key={file} className="wrap-anywhere">
              {file}
            </li>
          ))}
        </ul>
      )}
      {detail && (hasOutput || props.pushFailed) ? (
        <pre
          dir="ltr"
          tabIndex={0}
          aria-label={gt`What went wrong`}
          className="max-h-48 overflow-auto rounded-md bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {detail}
        </pre>
      ) : null}
    </div>
  );
}

function ChangeRow(props: {
  readonly environmentId: EnvironmentId;
  readonly change: GatekeeperChange;
}) {
  const gt = useGT();
  const { change } = props;
  return (
    <li className="list-none border-t">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(props.environmentId, change.threadId))}
        className="flex items-center gap-2.5 px-3.5 py-2.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <TeammateFace face={change.person.face} color={change.person.color} className="size-5.5" />
        <span className="min-w-0 flex-1">
          <span
            dir={textDirection(change.title)}
            className="block text-sm font-medium wrap-anywhere"
          >
            {change.title}
          </span>
          <span className="block text-xs text-muted-foreground wrap-anywhere">
            <bdi>{change.person.name}</bdi> ·{" "}
            {gt`${plural({ count: change.files }, { one: part`${{ count: change.files }} file`, other: part`${{ count: change.files }} files` })}`}
          </span>
        </span>
        <span className="shrink-0 text-xs">
          <DiffStatLabel
            additions={change.additions}
            deletions={change.deletions}
            layout="inline"
          />
        </span>
      </Link>
    </li>
  );
}

function ReturnForm(props: {
  readonly changes: ReadonlyArray<GatekeeperChange>;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onSend: (
    changeIds: ReadonlyArray<GatekeeperChange["id"]>,
    comment: string,
    button: HTMLElement,
  ) => Promise<void>;
}) {
  const id = useId();
  const [comment, setComment] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<GatekeeperChange["id"]>>(
    () => new Set(props.changes.length === 1 ? [props.changes[0]!.id] : []),
  );
  return (
    <div className="space-y-3 border-t px-3.5 py-3">
      {props.changes.length === 1 ? null : (
        <fieldset className="space-y-1">
          <legend className="pb-1 text-sm font-medium">
            <T>What goes back?</T>
          </legend>
          {props.changes.map((change) => (
            <label
              key={change.id}
              className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11"
            >
              <Checkbox
                checked={chosen.has(change.id)}
                onCheckedChange={(checked) =>
                  setChosen((current) => {
                    const next = new Set(current);
                    if (checked === true) next.add(change.id);
                    else next.delete(change.id);
                    return next;
                  })
                }
              />
              <span className="wrap-anywhere">{change.title}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={id}>
          <T>What should be different?</T>
        </Label>
        <Textarea
          id={id}
          autoFocus
          rows={3}
          maxLength={4_000}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={props.disabled || chosen.size === 0 || comment.trim() === ""}
          onClick={(event) => void props.onSend([...chosen], comment.trim(), event.currentTarget)}
        >
          <T>Send back</T>
        </Button>
        <Button size="sm" variant="outline" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}

/** A change that came back too often, or whose author could not go on. */
export function BlockedChangeCard(props: {
  readonly environmentId: EnvironmentId;
  readonly change: GatekeeperChange;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const titleId = useId();
  const { environmentId, change } = props;
  const actions = useFactoryActions(environmentId);
  const act = (action: "queue-again" | "discard") => actions.actOnChange({ id: change.id, action });
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cardClass(props.embedded)}
    >
      <h3
        id={titleId}
        className={props.embedded ? "sr-only" : "px-3.5 py-2.5 text-sm font-semibold"}
      >
        {change.reason === "author-failed"
          ? gt`${{ name: change.person.name }} could not correct it`
          : change.reason === "not-taken"
            ? gt`The work could not be read from its folder`
            : gt`It came back ${{ count: change.returns }} times and still does not pass`}
      </h3>
      <ul>
        <ChangeRow environmentId={environmentId} change={change} />
      </ul>
      {change.detail === null ? null : (
        <div className="border-t px-3.5 py-2.5">
          <pre
            dir="ltr"
            tabIndex={0}
            aria-label={gt`What went wrong`}
            className="max-h-48 overflow-auto rounded-md bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {change.detail}
          </pre>
        </div>
      )}
      <footer className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
        {actions.canOperate ? (
          <>
            <Button
              size="sm"
              disabled={actions.disabled}
              onClick={(event) => void followAnswer(event.currentTarget, act("queue-again"))}
            >
              <T>Check it again</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={actions.disabled}
              onClick={(event) => void followAnswer(event.currentTarget, act("discard"))}
            >
              <T>Take it out of the queue</T>
            </Button>
          </>
        ) : null}
        {actions.connected ? null : <NotConnected />}
        <span className="text-xs text-muted-foreground">
          <T>Its folder stays either way.</T>
        </span>
      </footer>
    </section>
  );
}
