import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_RULES_ANSWER_MAX_LENGTH,
  type ProjectRuleDraft,
  type ProjectRulesQuestion,
} from "@t3tools/contracts/projectRules";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useProjectRulesActions } from "../../state/projectRules";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { followAnswer } from "../chat/useMaestroActions";
import { SuggestionReview } from "../secondBrain/SuggestionReview";
import { NotConnected } from "../teammates/NotConnected";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { answerOf } from "./centralNeeds.logic";
import { MAKE_RULE_LABELS } from "./projectRulesText";

const OWN_ANSWER = "own";

const PROBLEMS: Readonly<
  Record<Extract<ProjectRuleDraft, { status: "failed" }>["problem"], string>
> = {
  busy: msg("Another suggestion for this note waits for you. Answer it first."),
  folder: msg("Choose the folder of this project's rules first."),
  secret: msg("The answer looks like it holds a password or key."),
  failed: msg("The notes folder did not respond as expected."),
};

/** One choice the project's rules do not settle. What the user answers can become a rule. */
export function RulesQuestionCard({
  environmentId,
  question,
  embedded = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly question: ProjectRulesQuestion;
  /** Inside a row that already says who asks what. */
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const answerId = useId();
  const actions = useProjectRulesActions(environmentId);
  const [option, setOption] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [makeRule, setMakeRule] = useState(true);
  const [reviewing, setReviewing] = useState(false);
  const [reviewed, setReviewed] = useState<"approved" | "closed" | null>(null);
  const { person, options, rule } = question;
  const { name } = person;
  const isOpen = question.status === "open";
  const chosen = option === null || option === OWN_ANSWER ? undefined : options[Number(option)];
  const answer = answerOf(chosen, text);
  const send = async (value: string | null) => {
    const result = await actions.answer({
      id: question.id,
      answer: value,
      makeRule: value !== null && makeRule,
    });
    if (result?.question.rule?.status === "suggested") setReviewing(true);
    return result !== null;
  };
  return (
    <section
      data-result
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn(
        "bg-card text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        embedded ? "rounded-b-xl" : "overflow-hidden rounded-xl border",
        !embedded && isOpen && "border-warning-foreground",
      )}
    >
      <h3
        id={titleId}
        className={cn(
          "flex items-center gap-2 px-3.5 py-2.5 text-sm font-semibold",
          embedded && "sr-only",
          isOpen ? "text-warning-foreground" : "text-muted-foreground",
        )}
      >
        <CircleHelpIcon aria-hidden className="size-3.5 shrink-0" />
        <T>The project's rules do not answer this</T>
      </h3>
      <div className={cn("space-y-0.5 px-3.5 py-2.5", !embedded && "border-t")}>
        {/* The row it opens under says it. */}
        {embedded ? null : (
          <p dir={textDirection(question.question)} className="text-sm font-semibold wrap-anywhere">
            {question.question}
          </p>
        )}
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {gt`Asked by ${{ name }}, in ${{ project: question.projectTitle }}.`}
        </p>
      </div>
      {isOpen && actions.canOperate ? (
        <div className="space-y-3 border-t px-3.5 py-3">
          {options.length === 0 ? null : (
            <RadioGroup
              value={option}
              onValueChange={(value) => setOption(value as string)}
              aria-labelledby={titleId}
            >
              {[...options.keys()].map((index) => (
                <Label key={index}>
                  <Radio value={String(index)} />
                  <span dir={textDirection(options[index]!)} className="wrap-anywhere">
                    {options[index]}
                  </span>
                </Label>
              ))}
              <Label>
                <Radio value={OWN_ANSWER} />
                <T>Another answer</T>
              </Label>
            </RadioGroup>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={answerId}>
              {options.length === 0 ? <T>Your answer</T> : <T>Details, or your own answer</T>}
            </Label>
            <Textarea
              id={answerId}
              rows={2}
              maxLength={PROJECT_RULES_ANSWER_MAX_LENGTH / 2}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (option === null && options.length > 0) setOption(OWN_ANSWER);
              }}
            />
          </div>
          <Label>
            <Checkbox checked={makeRule} onCheckedChange={(next) => setMakeRule(next)} />
            {m(MAKE_RULE_LABELS[question.kind])}
          </Label>
        </div>
      ) : null}
      <div
        aria-live="polite"
        className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5 text-sm"
      >
        {question.status === "gone" ? (
          <span className="text-muted-foreground">
            <T>No longer needed: the work ended first.</T>
          </span>
        ) : isOpen ? (
          actions.canOperate ? (
            <>
              <Button
                size="sm"
                disabled={actions.disabled || answer === ""}
                onClick={(event) => void followAnswer(event.currentTarget, send(answer))}
              >
                <T context="button, sends the answer to a question">Answer</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={actions.disabled}
                onClick={(event) => void followAnswer(event.currentTarget, send(null))}
              >
                <T>Let them decide</T>
              </Button>
            </>
          ) : null
        ) : question.answer === null ? (
          <span className="text-muted-foreground">{gt`You left this to ${{ name }}.`}</span>
        ) : (
          <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
            <span className="text-muted-foreground">
              <T>You answered:</T>
            </span>{" "}
            <bdi>{question.answer}</bdi>
          </span>
        )}
        {embedded ? (
          <OpenConversation environmentId={environmentId} question={question}>
            <T>Open conversation</T>
          </OpenConversation>
        ) : null}
        {isOpen && !actions.connected ? <NotConnected /> : null}
      </div>
      {rule === null || question.status !== "answered" ? null : rule.status === "failed" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5 text-sm"
        >
          <p className="min-w-0 flex-1 basis-60">
            <T>The answer was delivered. The rule was not made.</T>{" "}
            <span className="text-muted-foreground">{m(PROBLEMS[rule.problem])}</span>
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={actions.disabled || !actions.canOperate}
            onClick={() =>
              void actions.retrySuggestion(question.id).then((result) => {
                if (result?.question.rule?.status === "suggested") setReviewing(true);
              })
            }
          >
            <T>Try again</T>
          </Button>
        </div>
      ) : reviewing ? (
        <div className="flex h-[min(34rem,75dvh)] flex-col overflow-hidden border-t bg-background">
          <SuggestionReview
            key={rule.suggestionId}
            environmentId={environmentId}
            id={rule.suggestionId}
            connected={actions.connected}
            embedded
            onApproved={() => {
              setReviewing(false);
              setReviewed("approved");
            }}
            onClosed={() => {
              setReviewing(false);
              setReviewed("closed");
            }}
          />
        </div>
      ) : reviewed !== null ? (
        <p role="status" className="border-t px-3.5 py-2.5 text-sm text-muted-foreground">
          {reviewed === "approved" ? <T>It is a rule now.</T> : <T>The suggestion was closed.</T>}
        </p>
      ) : (
        <div className="border-t px-3.5 py-2.5">
          <Button size="sm" variant="outline" onClick={() => setReviewing(true)}>
            <T>See the suggested rule</T>
          </Button>
        </div>
      )}
    </section>
  );
}

function OpenConversation(props: {
  readonly environmentId: EnvironmentId;
  readonly question: ProjectRulesQuestion;
  readonly children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      render={
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(
            scopeThreadRef(props.environmentId, props.question.threadId),
          )}
        />
      }
    >
      {props.children}
    </Button>
  );
}
