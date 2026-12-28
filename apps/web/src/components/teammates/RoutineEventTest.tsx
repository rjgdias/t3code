import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  type ScheduledTaskId,
} from "@t3tools/contracts/baseSchemas";
import type { TeammateEventPreviewResult } from "@t3tools/contracts/teammateEvents";
import { T, useMessages } from "gt-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { routineFailureMessage } from "./teammateEventText";

export function RoutineEventTest(props: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
  readonly paused: boolean;
  readonly canRun: boolean;
  /** Null while the server writes the example. */
  readonly preview: AtomCommandResult<TeammateEventPreviewResult, unknown> | null;
  readonly onBack: () => void;
  readonly onHistory: () => void;
  readonly onOpenConversation: () => void;
}) {
  const m = useMessages();
  const { environmentId, taskId, preview, paused } = props;
  const runTest = useAtomCommand(serverEnvironment.testTeammateEvent, { reportFailure: false });
  // Kept over retries, so a test whose answer got lost does not run twice.
  const [commandId] = useState(() => CommandId.make(randomUUID()));
  const [progress, setProgress] = useState<"ready" | "sending" | "sent">("ready");
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setProgress("sending");
    setError(null);
    const result = await runTest({ environmentId, input: { taskId, commandId } });
    if (result._tag !== "Failure") {
      setProgress("sent");
      return;
    }
    setProgress("ready");
    if (!isAtomCommandInterrupted(result)) setError(routineFailureMessage(result, m));
  };

  return (
    <>
      <DialogPanel>
        <p className="text-sm">
          <T>
            This is the message the teammate would get, with a made-up event. Nothing on GitHub
            changes, and seeing it does not run a model.
          </T>
        </p>
        {preview === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Preparing the example…</T>
          </p>
        ) : preview._tag === "Failure" ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {routineFailureMessage(preview, m)}
          </p>
        ) : (
          <pre
            // Long examples scroll, so the keyboard needs a way in.
            tabIndex={0}
            className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border p-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {preview.value.prompt}
          </pre>
        )}
        {progress === "sent" ? (
          <p role="status" className="text-sm">
            <T>The test was sent to the teammate's conversation.</T>
          </p>
        ) : paused ? (
          <p className="text-sm text-muted-foreground">
            <T>The routine is paused. Resume it to run a test.</T>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            <T>
              Running the test uses the conversation's model and can count toward your usage limits.
            </T>
          </p>
        )}
        {error !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" autoFocus onClick={props.onBack}>
          <T>Back</T>
        </Button>
        {progress === "sent" ? (
          <>
            <Button variant="outline" onClick={props.onHistory}>
              <T>See history</T>
            </Button>
            <Button onClick={props.onOpenConversation}>
              <T>Open conversation</T>
            </Button>
          </>
        ) : (
          <Button
            disabled={
              progress === "sending" || paused || !props.canRun || preview?._tag !== "Success"
            }
            onClick={() => void run()}
          >
            <T>Run test</T>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
