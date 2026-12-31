import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useRef, useState } from "react";

import {
  composerDraftHasNonPromptContent,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { newMessageId } from "../../lib/utils";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ComposerSurface } from "../chat/ComposerSurface";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import { useTeammateActions } from "../teammates/useTeammateActions";
import { Button } from "../ui/button";

const NO_SKILLS: ReadonlyArray<never> = [];
const pasteAsText = () => {};

/** Writes in the Maestro's own draft, so what was typed here is there too. */
export function CentralComposer({
  maestro,
  threadId,
}: {
  readonly maestro: TeammateEntry;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, mainThread } = maestro;
  const { name } = maestro.teammate;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const draft = useComposerThreadDraft(threadRef);
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const clearComposerContent = useComposerDraftStore((store) => store.clearComposerContent);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { openConversation } = useTeammateActions();
  const connected = useEnvironmentConnected(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [cursor, setCursor] = useState(draft.prompt.length);
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | { readonly error: string }>(
    "idle",
  );
  // The same text sent again after a failure must not arrive twice.
  const attempt = useRef<{ readonly text: string; readonly id: MessageId } | null>(null);
  const running = useRef(false);
  const hasMore = composerDraftHasNonPromptContent(draft) || draft.teammateMentions.length > 0;
  const text = draft.prompt.trim();
  const canSend = canOperate && connected && !hasMore && text !== "" && status !== "sending";

  const send = async () => {
    if (!canSend || running.current) return;
    running.current = true;
    setStatus("sending");
    if (attempt.current?.text !== text) attempt.current = { text, id: newMessageId() };
    const sent = draft.prompt;
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: attempt.current.id, role: "user", text, attachments: [] },
        runtimeMode: mainThread?.runtimeMode ?? "approval-required",
        interactionMode: mainThread?.interactionMode ?? "default",
        createdAt: new Date().toISOString(),
        dispatchMode: "queue",
      },
    });
    running.current = false;
    if (result._tag === "Failure") {
      setStatus(
        isAtomCommandInterrupted(result) ? "idle" : { error: atomCommandFailureMessage(result, m) },
      );
      return;
    }
    attempt.current = null;
    // What was typed while it was sent stays.
    if (useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt === sent) {
      clearComposerContent(threadRef);
      setCursor(0);
    }
    setStatus("sent");
  };

  const openLink = (
    <Button size="xs" variant="ghost-muted" onClick={() => void openConversation(maestro)}>
      <T>Open conversation</T>
    </Button>
  );
  return (
    <div className="space-y-1.5">
      {hasMore ? (
        <p className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
          <T>This draft has attachments. Open the conversation to send it.</T>
          {openLink}
        </p>
      ) : null}
      <p
        role="status"
        className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground empty:hidden"
      >
        {status === "sent" ? (
          <>
            {gt`Sent to ${{ name }}.`}
            {openLink}
          </>
        ) : typeof status === "object" ? (
          <span className="text-destructive-foreground">{status.error}</span>
        ) : null}
      </p>
      <ComposerSurface.Shell className="max-w-none">
        <ComposerSurface.Host className="flex items-end gap-2 py-2 ps-4 pe-2">
          <div className="min-w-0 flex-1 py-1.5">
            <ComposerPromptEditor
              ariaLabel={gt`Message to ${{ name }}`}
              editorRef={editorRef}
              value={draft.prompt}
              cursor={cursor}
              contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
              skills={NO_SKILLS}
              disabled={!canOperate || hasMore}
              placeholder={gt`Send an idea, a link or a problem to ${{ name }}`}
              className="max-h-42 min-h-6"
              onChange={(value, nextCursor, _expanded, _mention, _contexts, textChanged) => {
                setCursor(nextCursor);
                if (!textChanged) return;
                setPrompt(threadRef, value);
                if (status !== "sending") setStatus("idle");
              }}
              onCommandKeyDown={(key, event) => {
                if (key !== "Enter" || event.shiftKey || event.isComposing) return false;
                void send();
                return true;
              }}
              onPaste={pasteAsText}
            />
          </div>
          <Button
            size="icon-pill"
            aria-label={gt`Send to ${{ name }}`}
            disabled={!canSend}
            onClick={() => void send()}
          >
            <ArrowUpIcon />
          </Button>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
