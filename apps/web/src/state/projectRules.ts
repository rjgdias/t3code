import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type ProjectRulesAnswerInput,
  ProjectRulesError,
  type ProjectRulesInterviewInput,
  type ProjectRulesQuestion,
  type ProjectRulesQuestionId,
  type ProjectRulesSetFolderInput,
  type ProjectRulesUpdate,
} from "@t3tools/contracts/projectRules";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useEnvironmentConnected } from "./environments";
import { useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";
import { useTeammates } from "./teammates";
import { useAtomCommand } from "./use-atom-command";

const NO_QUESTIONS: ReadonlyArray<ProjectRulesQuestion> = [];
const NO_FOLDERS: NonNullable<ProjectRulesUpdate["folders"]> = [];

/** Whether the rules can show here: an older server has none, and a session may not read notes. */
export function useCanReadProjectRules(environmentId: EnvironmentId | null): boolean {
  const supported = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.projectRules === true,
  );
  return useEnvironmentScope(environmentId, AuthFilesystemReadScope) && supported;
}

/** The questions of an environment and, with a project, its rules. Followed only while it shows. */
export function useProjectRules(environmentId: EnvironmentId | null, projectId: ProjectId | null) {
  const readable = useCanReadProjectRules(environmentId);
  const query = useEnvironmentQuery(
    environmentId !== null && readable
      ? serverEnvironment.projectRulesLive({ environmentId, input: { projectId } })
      : null,
    useMessages(),
  );
  return {
    readable,
    questions: query.data?.questions ?? NO_QUESTIONS,
    rules: query.data?.project ?? null,
    folders: query.data?.folders ?? NO_FOLDERS,
    storageProblem: query.data?.storageProblem ?? null,
    loaded: query.data !== null,
    error: query.error,
  };
}

const pathKey = (path: string) => path.normalize("NFC").toLowerCase();

/** The project whose folder of rules a note is in. Follows nothing without a note. */
export function useProjectOfNote(
  environmentId: EnvironmentId,
  path: string | null,
): ProjectId | null {
  const { folders } = useProjectRules(path === null ? null : environmentId, null);
  return path === null
    ? null
    : (folders.find(({ folder }) => pathKey(path).startsWith(`${pathKey(folder)}/`))?.projectId ??
        null);
}

/** The questions a teammate asked in this conversation. Other threads follow nothing. */
export function useThreadRulesQuestions(
  thread: ScopedThreadRef | null,
): ReadonlyArray<ProjectRulesQuestion> {
  const isTeammates = useTeammates().some(
    ({ environmentId, teammate }) =>
      thread !== null &&
      environmentId === thread.environmentId &&
      (teammate.mainThreadId === thread.threadId ||
        teammate.teamThreadIds.includes(thread.threadId)),
  );
  const { questions } = useProjectRules(isTeammates ? thread!.environmentId : null, null);
  const own = questions.filter(({ threadId }) => threadId === thread?.threadId);
  return own.length === 0 ? NO_QUESTIONS : own;
}

const isProjectRulesError = Schema.is(ProjectRulesError);

const REASONS: Readonly<Record<ProjectRulesError["reason"], string>> = {
  "not-found": msg("It is no longer here."),
  "not-allowed": msg("The work this was for already ended."),
  folder: msg("Choose the folder of this project's rules first."),
  "no-interviewer": msg("This needs a planner in the project or a Maestro."),
  work: msg("Could not do it now. Try again."),
  storage: msg("The file that keeps the rules' questions could not be saved."),
};

/** What only the user can do with the rules. One at a time. */
export function useProjectRulesActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const connected = useEnvironmentConnected(environmentId);
  const answer = useAtomCommand(serverEnvironment.answerProjectRulesQuestion, {
    reportFailure: false,
  });
  const retry = useAtomCommand(serverEnvironment.retryProjectRulesSuggestion, {
    reportFailure: false,
  });
  const setFolder = useAtomCommand(serverEnvironment.setProjectRulesFolder, {
    reportFailure: false,
  });
  const interview = useAtomCommand(serverEnvironment.startProjectRulesInterview, {
    reportFailure: false,
  });

  /** Null when it did not work, which a toast says. */
  const run = async <A>(
    title: string,
    send: () => Promise<AtomCommandResult<A, unknown>>,
    onRefused?: () => void,
  ): Promise<A | null> => {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    const result = await send();
    running.current = false;
    setBusy(false);
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      if (isProjectRulesError(error)) onRefused?.();
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: isProjectRulesError(error)
            ? m(REASONS[error.reason])
            : atomCommandFailureMessage(result, m),
        }),
      );
    }
    return null;
  };
  return {
    connected,
    canOperate: useEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    canWrite: useEnvironmentScope(environmentId, AuthFilesystemWriteScope),
    disabled: busy || !connected,
    answer: (input: ProjectRulesAnswerInput) =>
      run(gt`Could not send your answer`, () => answer({ environmentId, input })),
    retrySuggestion: (id: ProjectRulesQuestionId) =>
      run(gt`Could not make the rule`, () => retry({ environmentId, input: { id } })),
    setFolder: (input: ProjectRulesSetFolderInput) =>
      run(gt`Could not choose the folder`, () => setFolder({ environmentId, input })),
    startInterview: (input: ProjectRulesInterviewInput, onRefused: () => void) =>
      run(gt`Could not start the interview`, () => interview({ environmentId, input }), onRefused),
  };
}
