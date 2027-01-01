import { type CentralInput, type CentralItem, centralItems } from "@t3tools/client-runtime/central";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { isGatekeeper } from "@t3tools/client-runtime/factory";
import { noteFileName } from "@t3tools/client-runtime/second-brain";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MaestroPlan } from "@t3tools/contracts/maestro";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, InboxIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { textDirection } from "../../textDirection";
import { cn } from "~/lib/utils";
import { useProjectOfNote } from "../../state/projectRules";
import { buildThreadRouteParams } from "../../threadRoutes";
import { MaestroAskCard } from "../chat/MaestroAskCard";
import { MaestroPlanCard } from "../chat/MaestroPlanCard";
import { TeammateDecisionPanel } from "../chat/TeammateRequestCard";
import { useMaestroActions } from "../chat/useMaestroActions";
import { BlockedChangeCard, DeliveryCard } from "../factory/DeliveryCard";
import { PairDecisionCard } from "../factory/PairDecisionCard";
import { PlantedRunCard } from "../factory/PlantedRunCard";
import { RuleTrialCard } from "../factory/RuleTrialCard";
import { TeamProposalCard } from "../factory/TeamProposalCard";
import { SuggestionReview } from "../secondBrain/SuggestionReview";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { needRows } from "./centralNeeds.logic";
import { RulesQuestionCard } from "./RulesQuestionCard";
import { TrialFace } from "./ImproveStep";
import { useSuggestionTrial } from "./suggestionTrial";

const SHOWN = 4;
/** A plan this small shows whole in its row, so it can be approved from there. */
const SMALL_PLAN = 3;

/** Everything that waits for the user. An answered row stays until the user leaves the list. */
export function CentralNeeds(
  props: CentralInput & {
    readonly environmentId: EnvironmentId;
    readonly maestro: TeammateEntry;
    readonly onRevise: (plan: MaestroPlan) => void;
    /** The row a click on the board or the map leads to. */
    readonly need: string | null;
    readonly onNeedShown: () => void;
  },
) {
  const gt = useGT();
  const headingId = useId();
  const { environmentId } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const [openKey, setOpenKey] = useState(props.need);
  const [seenNeed, setSeenNeed] = useState(props.need);
  if (props.need !== seenNeed) {
    setSeenNeed(props.need);
    if (props.need !== null) setOpenKey(props.need);
  }
  const [all, setAll] = useState(false);
  const [held, setHeld] = useState<ReadonlyArray<CentralItem>>([]);

  const waiting = centralItems(props);
  const { items, count } = needRows({
    waiting,
    held,
    isInside: pointerInside || focusInside,
    openKey,
    questions: props.questions,
  });
  if (
    !arrayElementsEqual(
      items.map(({ key }) => key),
      held.map(({ key }) => key),
    )
  ) {
    setHeld(items);
  }
  const shown = all ? items : items.filter((item, index) => index < SHOWN || item.key === openKey);
  const more = items.length - shown.length;

  const focused = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus lives in the DOM, and the answer takes the button that held it away
  useEffect(() => {
    const active = document.activeElement;
    if (focused.current === null) return;
    if (active !== document.body && active !== headingRef.current) return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-need]") ?? [])];
    const index = rows.findIndex((row) => row.dataset.need === focused.current);
    if (index !== -1 && rows[index]!.dataset.settled === undefined) return;
    focused.current = null;
    const next = rows
      .slice(index + 1)
      .find((row) => row.dataset.settled === undefined)
      ?.querySelector<HTMLElement>("button, a");
    (next ?? headingRef.current)?.focus();
  });

  const { need, onNeedShown } = props;
  const needIsShown = need !== null && shown.some(({ key }) => key === need);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to and focuses a DOM row that the URL names
  useEffect(() => {
    if (!needIsShown) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-need]") ?? [])].find(
      ({ dataset }) => dataset.need === need,
    );
    row?.scrollIntoView({ block: "nearest" });
    row?.querySelector<HTMLElement>("button, a")?.focus({ preventScroll: true });
    onNeedShown();
  }, [need, needIsShown, onNeedShown]);

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        // Where focus goes while an answer is sent. Without it, the message box takes it.
        data-workspace-focus-default
        onFocus={() => setFocusInside(false)}
        className="rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {count === 0
          ? gt`Waiting for you`
          : gt`${plural({ count }, { one: part`I need you for ${{ count }} thing`, other: part`I need you for ${{ count }} things` })}`}
      </h2>
      <p role="status" className="sr-only">
        {count === 0
          ? gt`Nothing is waiting for you.`
          : gt`${plural({ count }, { one: part`${{ count }} waits for you`, other: part`${{ count }} wait for you` })}`}
      </p>
      {items.length === 0 ? (
        <p aria-hidden className="text-sm text-muted-foreground">
          {gt`Nothing is waiting for you.`}
        </p>
      ) : (
        <ul
          ref={listRef}
          className="space-y-2"
          onPointerEnter={() => setPointerInside(true)}
          onPointerLeave={() => setPointerInside(false)}
          onFocus={(event) => {
            setFocusInside(true);
            const row = (event.target as HTMLElement).closest<HTMLElement>("[data-need]");
            focused.current = row?.dataset.need ?? null;
          }}
          onBlur={(event) => {
            // Without a next element the button may just have gone away with its answer.
            if (event.relatedTarget === null) return;
            if (event.currentTarget.contains(event.relatedTarget)) return;
            setFocusInside(false);
            focused.current = null;
          }}
        >
          {shown.map((item) => (
            <NeedRow
              key={item.key}
              environmentId={environmentId}
              item={item}
              maestro={props.maestro}
              entries={props.entries}
              settled={!waiting.some(({ key }) => key === item.key)}
              expanded={item.key === openKey}
              onToggle={() => setOpenKey(item.key === openKey ? null : item.key)}
              onRevise={props.onRevise}
            />
          ))}
        </ul>
      )}
      {more > 0 ? (
        <Button size="sm" variant="ghost-muted" onClick={() => setAll(true)}>
          {gt`See ${{ count: more }} more`}
        </Button>
      ) : null}
    </section>
  );
}

function NeedRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: CentralItem;
  readonly maestro: TeammateEntry;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly settled: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onRevise: (plan: MaestroPlan) => void;
}) {
  const titleId = useId();
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const { environmentId, item, settled } = props;
  const actions = useMaestroActions(environmentId);
  const look = useRowLook(item, props.maestro, props.entries);
  const suggestion = item.kind === "suggestion" ? item.suggestion : null;
  const trial = useSuggestionTrial(
    environmentId,
    suggestion?.id ?? null,
    useProjectOfNote(environmentId, suggestion?.path ?? null),
  );
  const canExpand = item.kind !== "thread" && (!settled || item.kind === "question");
  const expanded = props.expanded && canExpand;
  // Who may only read sees what it is about, and no button that promises an answer.
  const answers = look.answers && actions.canOperate;
  return (
    <li
      data-need={item.key}
      data-settled={settled || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        props.onToggle();
        toggleRef.current?.focus();
      }}
      className="rounded-xl border bg-background"
    >
      <div className="flex min-h-14.5 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        {item.kind === "trial" ? (
          <TrialFace trial={item.trial} className="size-8 rounded-lg" />
        ) : look.person === null ? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
            <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
          </span>
        ) : (
          <TeammateFace
            face={look.person.face}
            color={look.person.color}
            className="size-8 rounded-lg"
          />
        )}
        <div className="min-w-48 flex-1">
          <p
            id={titleId}
            dir={textDirection(look.title)}
            className={cn("text-sm font-semibold wrap-anywhere", !expanded && "line-clamp-2")}
          >
            {look.title}
          </p>
          <div className="text-xs text-muted-foreground wrap-anywhere">{look.detail}</div>
        </div>
        <div className="ms-auto flex items-center gap-2">
          {settled ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckIcon aria-hidden className="size-3.5" />
              <T context="nothing more to do for this item">Answered</T>
            </span>
          ) : null}
          {canExpand ? (
            <Button
              ref={toggleRef}
              size="sm"
              variant={answers && actions.connected && !expanded ? "default" : "secondary"}
              aria-expanded={expanded}
              aria-controls={expanded ? panelId : undefined}
              aria-describedby={titleId}
              onClick={props.onToggle}
            >
              {expanded ? (
                <T context="button, folds the details away">Close</T>
              ) : look.answers && !answers ? (
                <T context="button, shows the details">See</T>
              ) : (
                look.action
              )}
            </Button>
          ) : item.kind === "thread" ? (
            <Button
              size="sm"
              variant="secondary"
              aria-describedby={titleId}
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, item.thread.id))}
                />
              }
            >
              <T>Open conversation</T>
            </Button>
          ) : null}
          {item.kind === "plan" &&
          !settled &&
          !expanded &&
          actions.canOperate &&
          item.plan.jobs.length <= SMALL_PLAN ? (
            <Button
              size="sm"
              disabled={actions.disabled}
              aria-describedby={titleId}
              onClick={() => void actions.decidePlan(item.plan.id, "start")}
            >
              <T context="button, approves the Maestro's plan">You can start</T>
            </Button>
          ) : null}
        </div>
      </div>
      {expanded ? (
        <div id={panelId} role="region" aria-labelledby={titleId} className="border-t">
          {item.kind === "plan" ? (
            <MaestroPlanCard
              embedded
              environmentId={environmentId}
              plan={item.plan}
              onRevise={props.onRevise}
            />
          ) : item.kind === "ask" ? (
            <MaestroAskCard embedded environmentId={environmentId} ask={item.ask} threadId={null} />
          ) : item.kind === "question" ? (
            <RulesQuestionCard embedded environmentId={environmentId} question={item.question} />
          ) : item.kind === "decision" ? (
            <div className="p-3.5">
              <TeammateDecisionPanel
                environmentId={environmentId}
                request={item.request}
                disabled={!actions.canOperate || actions.disabled}
              />
            </div>
          ) : item.kind === "proposal" ? (
            <TeamProposalCard embedded environmentId={environmentId} proposal={item.proposal} />
          ) : item.kind === "pair" ? (
            <PairDecisionCard embedded environmentId={environmentId} pair={item.pair} />
          ) : item.kind === "delivery" ? (
            <DeliveryCard
              embedded
              environmentId={environmentId}
              batch={item.batch}
              changes={item.changes}
            />
          ) : item.kind === "change" ? (
            <BlockedChangeCard embedded environmentId={environmentId} change={item.change} />
          ) : item.kind === "planted" ? (
            <PlantedRunCard embedded environmentId={environmentId} run={item.run} />
          ) : item.kind === "trial" ? (
            <RuleTrialCard embedded environmentId={environmentId} trial={item.trial} />
          ) : item.kind === "suggestion" ? (
            <div className="flex h-[min(34rem,75dvh)] flex-col overflow-hidden rounded-b-xl">
              <SuggestionReview
                environmentId={environmentId}
                id={item.suggestion.id}
                connected={actions.connected}
                embedded
                trial={trial}
                onApproved={props.onToggle}
                onClosed={props.onToggle}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function useRowLook(
  item: CentralItem,
  maestro: TeammateEntry,
  entries: ReadonlyArray<TeammateEntry>,
): {
  readonly person: { readonly face: string; readonly color: string } | null;
  readonly title: string;
  readonly detail: ReactNode;
  readonly action: ReactNode;
  /** The button answers, so it is the one that stands out. */
  readonly answers: boolean;
} {
  const gt = useGT();
  switch (item.kind) {
    case "plan": {
      const { jobs } = item.plan;
      const count = jobs.length;
      const isSmall = count <= SMALL_PLAN;
      return {
        person: maestro.teammate,
        title: gt`${plural({ count }, { one: part`Plan with ${{ count }} job`, other: part`Plan with ${{ count }} jobs` })}`,
        detail: isSmall ? (
          <ul>
            {jobs.map((job) => (
              <li key={job.id}>
                <bdi>{job.title}</bdi> · <bdi>{job.person.name}</bdi>
                {job.mode === "pair" ? (
                  <span className="block text-warning-foreground">
                    <T>Two do it, two review it blind. It costs almost twice as much.</T>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <span className="line-clamp-2">{jobs.map(({ title }) => title).join(" · ")}</span>
        ),
        action: isSmall ? <T context="button, shows the details">See</T> : <T>See the plan</T>,
        answers: !isSmall,
      };
    }
    case "ask": {
      const { name } = item.ask.person;
      return {
        person: item.ask.person,
        title: item.ask.description,
        detail:
          item.ask.projectTitle === null
            ? gt`${{ name }} needs your yes`
            : gt`${{ name }} needs your yes, in ${{ project: item.ask.projectTitle }}`,
        action: <T context="button, sends the answer to a question">Answer</T>,
        answers: true,
      };
    }
    case "question":
      return {
        person: item.question.person,
        title: item.question.question,
        detail: gt`The rules of ${{ project: item.question.projectTitle }} do not say. Your answer can become one.`,
        action: <T context="button, sends the answer to a question">Answer</T>,
        answers: true,
      };
    case "decision": {
      const person = item.request.decision?.person ?? null;
      return {
        person,
        title:
          person === null
            ? gt`A request needs you`
            : gt`${{ name: person.name }} does not know whether to go on`,
        detail: <span className="line-clamp-2">{item.request.decision?.summary}</span>,
        action: <T context="button, sends the answer to a question">Answer</T>,
        answers: true,
      };
    }
    case "thread":
      return {
        person: item.entry.teammate,
        title: gt`${{ name: item.entry.teammate.name }} is waiting for you`,
        detail: item.thread.title || gt`Untitled thread`,
        action: null,
        answers: false,
      };
    case "suggestion": {
      const { suggestion } = item;
      const owner = entries.find(
        ({ teammate }) =>
          teammate.mainThreadId === suggestion.threadId ||
          teammate.teamThreadIds.includes(suggestion.threadId),
      );
      return {
        person: owner?.teammate ?? null,
        title: gt`Suggestion for ${{ name: noteFileName(suggestion.path) }}`,
        detail: <span className="line-clamp-2">{suggestion.reason}</span>,
        action: <T context="button, shows the details">See</T>,
        answers: false,
      };
    }
    case "proposal": {
      const { items, projectTitle } = item.proposal;
      const count = items.length;
      return {
        person: maestro.teammate,
        title: gt`Changes to the team of ${{ project: projectTitle }}`,
        detail: gt`${plural({ count }, { one: part`${{ count }} change, applied only if you accept`, other: part`${{ count }} changes, applied only if you accept` })}`,
        action: <T context="button, shows the details">See</T>,
        answers: true,
      };
    }
    case "pair": {
      const { title, question, projectTitle } = item.pair;
      return {
        person: maestro.teammate,
        title: gt`Choose a version of ${{ title }}`,
        detail:
          question === "serious-defect"
            ? gt`A serious defect was left after 2 rounds, in ${{ project: projectTitle }}`
            : question === "not-corrected"
              ? gt`Its author could not correct what was found, in ${{ project: projectTitle }}`
              : question === "no-review"
                ? gt`Nobody could review it, in ${{ project: projectTitle }}`
                : gt`The reviewers did not agree, in ${{ project: projectTitle }}`,
        action: <T context="button, shows two versions to choose from">Choose</T>,
        answers: true,
      };
    }
    case "delivery": {
      const { batch, changes } = item;
      const { branch } = batch;
      const count = batch.changeIds.length;
      const guard = entries.find(
        ({ teammate }) => isGatekeeper(teammate) && teammate.projectId === batch.projectId,
      );
      return {
        person: guard?.teammate ?? null,
        title:
          batch.status === "delivered"
            ? gt`It entered ${{ branch }}. It could not be sent.`
            : batch.status === "blocked"
              ? gt`Nothing was merged into ${{ branch }}`
              : gt`${plural({ count }, { one: part`${{ count }} change ready to enter ${{ branch }}`, other: part`${{ count }} changes ready to enter ${{ branch }}` })}`,
        detail: (
          <span className="line-clamp-2">{changes.map(({ title }) => title).join(" · ")}</span>
        ),
        action: <T context="button, shows the details">See</T>,
        answers: true,
      };
    }
    case "planted": {
      const { run } = item;
      const count = run.defects.filter(({ outcome }) => outcome === "missed").length;
      const guard = entries.find(
        ({ teammate }) => isGatekeeper(teammate) && teammate.projectId === run.projectId,
      );
      return {
        person: guard?.teammate ?? null,
        title: gt`${plural({ count }, { one: part`${{ count }} defect passed without being caught`, other: part`${{ count }} defects passed without being caught` })}`,
        detail: gt`In the checks of ${{ project: run.projectTitle }}`,
        action: <T context="button, shows the details">See</T>,
        answers: true,
      };
    }
    case "trial": {
      const { trial } = item;
      return {
        person: trial.proposedBy,
        title:
          trial.status === "suggested"
            ? gt`${{ name: trial.proposedBy?.name ?? "" }} suggests trying a rule`
            : trial.status === "failed"
              ? gt`The trial of a rule did not finish`
              : trial.result === "won"
                ? gt`The rule won its trial. Does it stay?`
                : trial.result === "lost"
                  ? gt`The rule lost its trial. Does it go?`
                  : gt`The trial of a rule was a tie`,
        detail: (
          <span dir={textDirection(trial.rule)} className="line-clamp-2">
            “{trial.rule}”
          </span>
        ),
        action: <T context="button, shows the details">See</T>,
        answers: true,
      };
    }
    case "change": {
      const { title, person } = item.change;
      return {
        person,
        title: gt`${{ title }} could not enter`,
        detail:
          item.change.reason === "author-failed"
            ? gt`${{ name: person.name }} could not correct it`
            : item.change.reason === "not-taken"
              ? gt`The work could not be read from its folder`
              : gt`It came back ${{ count: item.change.returns }} times and still does not pass`,
        action: <T context="button, shows the details">See</T>,
        answers: true,
      };
    }
  }
}
