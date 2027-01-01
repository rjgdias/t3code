import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { maestroOf } from "@t3tools/client-runtime/maestro";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PlantedRun } from "@t3tools/contracts/plantedDefects";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions } from "../../state/factory";
import { useTeammates } from "../../state/teammates";
import { followAnswer } from "../chat/useMaestroActions";
import { NotConnected } from "../teammates/NotConnected";
import { useTeammateActions } from "../teammates/useTeammateActions";
import { Button } from "../ui/button";
import { FactoryDiffDialog } from "./FactoryDiffDialog";
import { PLANTED_KINDS } from "./plantedText";

/** The planted defects that no check noticed, for the person to ask for tests. */
export function PlantedRunCard(props: {
  readonly environmentId: EnvironmentId;
  readonly run: PlantedRun;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const { environmentId, run } = props;
  const actions = useFactoryActions(environmentId);
  const maestro = maestroOf(useTeammates(), environmentId);
  const { openConversation } = useTeammateActions();
  const [shown, setShown] = useState<string | null>(null);
  const missed = run.defects.filter(({ outcome }) => outcome === "missed");
  const open = missed.filter(({ coverRequestedAt }) => coverRequestedAt === null);
  const asked = missed.findLast(({ coverRequestedAt }) => coverRequestedAt !== null);
  const shownDefect = missed.find(({ id }) => id === shown);
  const count = missed.length;
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "overflow-hidden bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.embedded ? "rounded-b-xl" : "rounded-xl border",
      )}
    >
      <header className="space-y-0.5 px-3.5 py-2.5">
        <h3
          id={titleId}
          // The row it opens under says the same.
          className={cn("text-sm font-semibold wrap-anywhere", props.embedded && "sr-only")}
        >
          {gt`${plural({ count }, { one: part`${{ count }} defect passed without being caught`, other: part`${{ count }} defects passed without being caught` })}`}
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>Sometimes the swap does not change what the code does. Check it first.</T>
        </p>
      </header>
      <ul className="border-t">
        {missed.map((defect) => {
          const place = `${defect.file}:${defect.line}`;
          return (
            <li key={defect.id} className="flex gap-3 px-3.5 py-2.5 not-first:border-t">
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <p>
                  <bdi dir="ltr" className="font-mono wrap-anywhere">
                    {place}
                  </bdi>{" "}
                  <span className="text-muted-foreground">{m(PLANTED_KINDS[defect.kind])}</span>
                </p>
                <div dir="ltr" className="font-mono">
                  {(
                    [
                      ["−", defect.before, "text-destructive-foreground"],
                      ["+", defect.after, "text-success-foreground"],
                    ] as const
                  ).map(([sign, line, color]) => (
                    <p key={sign} className={cn("line-clamp-3 wrap-anywhere", color)}>
                      {sign} {line.trim()}
                    </p>
                  ))}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-label={gt`Open ${{ place }}`}
                onClick={() => setShown(defect.id)}
              >
                <T context="button, opens the code">Open</T>
              </Button>
            </li>
          );
        })}
      </ul>
      <footer className="space-y-1.5 border-t px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {open.length > 0 && maestro !== null && actions.canOperate ? (
            <Button
              size="sm"
              disabled={actions.disabled}
              onClick={(event) =>
                void followAnswer(
                  event.currentTarget,
                  actions.actOnPlanted({
                    action: "cover",
                    id: run.id,
                    defectIds: open.map(({ id }) => id),
                  }),
                )
              }
            >
              <T>Ask the Maestro for tests</T>
            </Button>
          ) : null}
          {asked === undefined ? null : (
            <>
              <span role="status" className="text-xs text-muted-foreground">
                {gt`Asked the Maestro ${{ time: formatRelativeTimeLabel(asked.coverRequestedAt!, m) }}`}
              </span>
              {maestro === null ? null : (
                <Button size="sm" variant="outline" onClick={() => void openConversation(maestro)}>
                  <T>Open conversation</T>
                </Button>
              )}
            </>
          )}
          {run.dismissedAt === null && open.length > 0 && actions.canOperate ? (
            <span className="ms-auto">
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={actions.disabled}
                onClick={(event) =>
                  void followAnswer(
                    event.currentTarget,
                    actions.actOnPlanted({ action: "dismiss", id: run.id }),
                  )
                }
              >
                <T context="button, puts this aside without doing anything">Dismiss</T>
              </Button>
            </span>
          ) : null}
          {actions.connected ? null : <NotConnected />}
        </div>
        {open.length > 0 && maestro !== null && actions.canOperate ? (
          <p className="text-xs text-muted-foreground">
            <T>The Maestro sends you a plan, and nothing starts without your yes.</T>
          </p>
        ) : null}
      </footer>
      {shownDefect === undefined ? null : (
        <FactoryDiffDialog
          environmentId={environmentId}
          title={`${shownDefect.file}:${shownDefect.line}`}
          initialView={shownDefect.id}
          place={{ file: shownDefect.file, line: shownDefect.line }}
          views={[
            {
              key: shownDefect.id,
              label: shownDefect.file,
              input: { kind: "planted", runId: run.id, defectId: shownDefect.id },
            },
          ]}
          onClose={() => setShown(null)}
        />
      )}
    </section>
  );
}
