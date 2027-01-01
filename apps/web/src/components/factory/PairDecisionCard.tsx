import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { keptVersions } from "@t3tools/client-runtime/factory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MaestroPair,
  PairDefect,
  PairVersion,
  PairWriter,
} from "@t3tools/contracts/maestroPair";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions } from "../../state/factory";
import { textDirection } from "../../textDirection";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { followAnswer } from "../chat/useMaestroActions";
import { NotConnected } from "../teammates/NotConnected";
import { TeammateFace } from "../teammates/TeammateFace";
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
import { CheckList } from "./CheckList";
import { type DiffPlace, FactoryDiffDialog } from "./FactoryDiffDialog";
import { LOOKS } from "./factoryText";

/** Two versions of one job and what the reviewers said, for the person to choose. */
export function PairDecisionCard(props: {
  readonly environmentId: EnvironmentId;
  readonly pair: MaestroPair;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const titleId = useId();
  const { environmentId, pair } = props;
  const actions = useFactoryActions(environmentId);
  const [shown, setShown] = useState<{
    readonly view: string;
    readonly place: DiffPlace | null;
  } | null>(null);
  const [discards, setDiscards] = useState<PairVersion | null>(null);
  const isOpen = pair.phase === "needs-person";
  const { title } = pair;
  const writers = pair.writers.filter(({ commit }) => commit !== null);
  const kept = keptVersions(pair);
  const failed = pair.reviewers.filter(({ state }) => state === "failed");
  const answered = pair.reviewers.filter(({ vote }) => vote !== null);
  const names = (people: typeof pair.reviewers) =>
    formatConjunctionList(
      people.map(({ person }) => person.name),
      locale,
      m,
    );
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "@container/pair overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.embedded ? "rounded-b-xl" : "rounded-xl border",
      )}
    >
      <header className="space-y-0.5 px-3.5 py-2.5">
        <h3
          id={titleId}
          dir={textDirection(title)}
          // The row it opens under says the same.
          className={cn("text-sm font-semibold wrap-anywhere", props.embedded && "sr-only")}
        >
          {pair.chosen === null
            ? gt`Choose a version of ${{ title }}`
            : gt`You chose version ${{ version: pair.chosen }} of ${{ title }}`}
        </h3>
        <p className="text-xs text-muted-foreground">
          {pair.question === "serious-defect" ? (
            <T>A serious defect was left after 2 rounds.</T>
          ) : pair.question === "not-corrected" ? (
            <T>
              The author could not correct what was found, so nobody reviewed it again. Both
              versions are as they were.
            </T>
          ) : pair.question === "no-review" ? (
            <T>Nobody could review it, so nobody chose.</T>
          ) : pair.question === "disagreement" ? (
            <T>The reviewers did not agree.</T>
          ) : null}
        </p>
        {failed.length > 0 && answered.length > 0 ? (
          <p className="text-xs text-warning-foreground wrap-anywhere">
            {gt`Only ${{ answered: names(answered) }} answered. ${{ failed: names(failed) }} could not.`}
          </p>
        ) : null}
      </header>
      <ul className="grid border-t @min-[40rem]/pair:grid-cols-2">
        {pair.writers.map((writer) => (
          <PairVersionColumn
            key={writer.version}
            pair={pair}
            writer={writer}
            onDefect={(defect) =>
              setShown({
                view: String(defect.version),
                place: { file: defect.file, line: defect.line },
              })
            }
          >
            {isOpen && actions.canOperate && writer.commit !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={actions.disabled}
                aria-label={gt`Use version ${{ version: writer.version }}`}
                onClick={(event) =>
                  void followAnswer(
                    event.currentTarget,
                    actions.decidePair({ id: pair.id, version: writer.version }),
                  )
                }
              >
                <T>Use this version</T>
              </Button>
            ) : !isOpen && kept.includes(writer.version) ? (
              <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {gt`Version ${{ version: writer.version }} was kept`}
                {actions.canOperate ? (
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={actions.disabled}
                    onClick={() => setDiscards(writer.version)}
                  >
                    <T>Discard…</T>
                  </Button>
                ) : null}
              </span>
            ) : null}
          </PairVersionColumn>
        ))}
      </ul>
      {answered.length === 0 ? null : (
        <div className="space-y-3 border-t px-3.5 py-3">
          {answered.map(({ person, vote }) => (
            <div key={person.teammateId} className="flex gap-2.5">
              <TeammateFace face={person.face} color={person.color} className="size-5.5" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium wrap-anywhere">
                  {vote!.preferred === null
                    ? gt`${{ name: person.name }} prefers neither`
                    : gt`${{ name: person.name }} prefers version ${{ version: vote!.preferred }}`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {gt`In this text, A is version ${{ a: vote!.letterA }} and B is version ${{ b: vote!.letterA === 1 ? 2 : 1 }}.`}
                </p>
                <p
                  dir={textDirection(vote!.reason)}
                  className="mt-1 whitespace-pre-wrap wrap-anywhere"
                >
                  {vote!.reason}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
      <footer className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
        {writers.length > 0 ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShown({ view: String(writers[0]!.version), place: null })}
          >
            {writers.length > 1 ? <T>Compare the code</T> : <T>See the code</T>}
          </Button>
        ) : null}
        {isOpen && actions.canOperate ? (
          <span className="ms-auto">
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={actions.disabled}
              onClick={(event) =>
                void followAnswer(
                  event.currentTarget,
                  actions.decidePair({ id: pair.id, version: null }),
                )
              }
            >
              <T>End without choosing</T>
            </Button>
          </span>
        ) : null}
        {actions.connected ? null : <NotConnected />}
      </footer>
      {shown === null ? null : (
        <FactoryDiffDialog
          environmentId={environmentId}
          title={title}
          initialView={shown.view}
          place={shown.place}
          views={[
            ...writers.map(({ version }) => ({
              key: String(version),
              label: gt`Version ${{ version }}`,
              input: { kind: "version" as const, pairId: pair.id, version },
            })),
            ...(writers.length > 1
              ? [
                  {
                    key: "between",
                    label: gt`Between the two`,
                    input: { kind: "between" as const, pairId: pair.id },
                  },
                ]
              : []),
          ]}
          onClose={() => setShown(null)}
        />
      )}
      {discards === null ? null : (
        <AlertDialog open onOpenChange={(open) => !open && setDiscards(null)}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Discard version ${{ version: discards }}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                <T>Its folder is deleted. The conversation stays, and so does the other version.</T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                size="sm"
                variant="destructive"
                disabled={actions.disabled}
                onClick={() => {
                  void actions.discardVersion({ id: pair.id, version: discards });
                  setDiscards(null);
                }}
              >
                <T>Discard</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </section>
  );
}

/** One version, what the checks said about it and what the reviewers found. */
export function PairVersionColumn(props: {
  readonly pair: Pick<MaestroPair, "reviewers">;
  /** For where the two are known by something else than their number. */
  readonly title?: string;
  readonly writer: PairWriter;
  readonly onDefect: (defect: PairDefect) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { pair, writer } = props;
  const { version } = writer;
  const preferredBy = pair.reviewers.flatMap(({ person, vote }) =>
    vote?.preferred === version ? [person.name] : [],
  );
  const defects = pair.reviewers
    .flatMap(({ person, vote }) =>
      (vote?.defects ?? []).flatMap((defect) =>
        defect.version === version ? [{ defect, by: person.name }] : [],
      ),
    )
    .toSorted(
      (left, right) =>
        Number(right.defect.severity === "serious") - Number(left.defect.severity === "serious"),
    );
  return (
    <li className="flex min-w-0 list-none flex-col gap-2.5 px-3.5 py-3 not-first:border-t @min-[40rem]/pair:not-first:border-s @min-[40rem]/pair:not-first:border-t-0">
      <div className="flex items-center gap-2">
        <TeammateFace face={writer.person.face} color={writer.person.color} className="size-5.5" />
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold">{props.title ?? gt`Version ${{ version }}`}</h4>
          <p dir="auto" className="truncate text-xs text-muted-foreground">
            {writer.person.name}
          </p>
        </div>
        {writer.commit === null ? null : (
          <span className="shrink-0 text-xs">
            <DiffStatLabel
              additions={writer.additions}
              deletions={writer.deletions}
              layout="inline"
            />
          </span>
        )}
      </div>
      {writer.commit === null ? (
        <p className="text-sm text-destructive-foreground">
          <T>This version was not finished.</T>
        </p>
      ) : (
        <>
          <CheckList checks={writer.checks} />
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {preferredBy.length === 0
              ? gt`No reviewer preferred it.`
              : gt`Preferred by ${{ names: formatConjunctionList(preferredBy, locale, m) }}.`}
          </p>
          {defects.length === 0 ? null : (
            <ul className="space-y-1">
              {defects.map(({ defect, by }) => {
                const isSerious = defect.severity === "serious";
                const look = isSerious ? LOOKS.failed : LOOKS.idle;
                return (
                  <li key={`${by}:${defect.file}:${defect.line}:${defect.text}`}>
                    <button
                      type="button"
                      onClick={() => props.onDefect(defect)}
                      className="-mx-1.5 flex w-[calc(100%+--spacing(3))] cursor-pointer gap-1.5 rounded-md px-1.5 py-1 text-start text-xs outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
                    >
                      <look.icon
                        aria-hidden
                        className={cn("mt-0.5 size-3.5 shrink-0", look.color)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className={cn("font-medium", look.color)}>
                          {isSerious ? <T>Serious</T> : <T>Light</T>}
                        </span>{" "}
                        <span dir={textDirection(defect.text)} className="wrap-anywhere">
                          {defect.text}
                        </span>
                        <span
                          dir="ltr"
                          className="block font-mono text-muted-foreground wrap-anywhere"
                        >
                          {defect.line === null ? defect.file : `${defect.file}:${defect.line}`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      <div className="mt-auto">{props.children}</div>
    </li>
  );
}
