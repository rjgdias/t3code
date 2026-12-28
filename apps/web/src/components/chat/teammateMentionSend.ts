import {
  plainTeammateMentions,
  type TeammateMention,
} from "@t3tools/client-runtime/teammate-mentions";
import {
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TeammateRequest, TeammateRequestError } from "@t3tools/contracts/teammateRequest";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { buildMessageContext } from "../../lib/composerContextRecords";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { randomUUID } from "../../lib/utils";
import {
  boundAttachmentIds,
  type ComposerSendSnapshot,
  withMessageContext,
} from "../ChatView.logic";
import { prepareTurnAttachments } from "./chatViewSend";

const isTeammateRequestError = Schema.is(TeammateRequestError);

const REASON_MESSAGES: Partial<Record<TeammateRequestError["reason"], string>> = {
  "not-found": msg("One of these teammates no longer exists."),
  thread: msg("This thread could not be found."),
  "not-allowed": msg("This thread cannot call teammates."),
  storage: msg("The teammate requests file could not be saved."),
};

/** Hands a message to the teammates it names. The thread's own agent gets nothing. */
export async function sendTeammateMentions(input: {
  readonly environmentId: EnvironmentId;
  readonly originThreadId: ThreadId;
  readonly mentions: ReadonlyArray<TeammateMention>;
  readonly snapshot: ComposerSendSnapshot;
  readonly usesAttachmentUploads: boolean;
  readonly draftTarget: ComposerThreadTarget;
}): Promise<ReadonlyArray<TeammateRequest>> {
  const { environmentId, mentions, snapshot } = input;
  const attachments = await prepareTurnAttachments({
    environmentId,
    attachments: snapshot.attachments,
    usesAttachmentUploads: input.usesAttachmentUploads,
    draftTarget: input.draftTarget,
  });
  const stored = attachments.filter((attachment) => !("dataUrl" in attachment));
  if (stored.length !== attachments.length) throw new Error("Attachments were not uploaded.");
  const ids = boundAttachmentIds(attachments, snapshot.attachments);
  const { text, context } = withMessageContext({
    text: plainTeammateMentions(snapshot.messageText, mentions) || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    context: buildMessageContext({
      ...snapshot,
      attachments: snapshot.attachments.map((attachment, index) => ({
        attachment,
        attachmentId: ids[index]!,
      })),
    }),
  });
  const request = {
    environmentId,
    input: {
      requestId: randomUUID(),
      originThreadId: input.originThreadId,
      teammateIds: mentions.map(({ teammateId }) => teammateId),
      text,
      attachments: stored,
      ...(context ? { context } : {}),
    },
  };
  const send = () => runAtomCommand(appAtomRegistry, serverEnvironment.sendToTeammates, request);
  const first = await send();
  // A lost connection can hide an answer. The same id reaches nobody twice.
  const sent =
    first._tag === "Failure" && isAtomCommandOutcomeUnknown(first) ? await send() : first;
  if (sent._tag === "Failure") throw squashAtomCommandFailure(sent);
  return sent.value.requests;
}

export function teammateSendFailureMessage(error: unknown, m: M): string {
  const known = isTeammateRequestError(error) ? REASON_MESSAGES[error.reason] : undefined;
  if (known !== undefined) return m(known);
  return error instanceof Error ? error.message : m(msg("Try again."));
}
