import { skillFolderName } from "@t3tools/client-runtime/skill-settings";
import {
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_INSTRUCTIONS_MAX_CHARS,
  type SkillDetails,
} from "@t3tools/contracts/agentSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { formatSkillsError, skillNameMessage, skillsErrorReason } from "./skillsCopy";

export type SkillEditorMode =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly skill: SkillDetails };

export function SkillEditorDialog({
  environmentId,
  mode,
  takenNames,
  finalFocus,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** Null while closed. */
  readonly mode: SkillEditorMode | null;
  readonly takenNames: ReadonlyArray<string>;
  readonly finalFocus: () => HTMLElement | null;
  readonly onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    // A click outside would throw away the instructions being written.
    <Dialog
      open={mode !== null}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-xl" finalFocus={finalFocus} showCloseButton={!saving}>
        {mode === null ? null : (
          <SkillForm
            environmentId={environmentId}
            mode={mode}
            takenNames={takenNames}
            saving={saving}
            onSavingChange={setSaving}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function SkillForm({
  environmentId,
  mode,
  takenNames,
  saving,
  onSavingChange,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly mode: SkillEditorMode;
  readonly takenNames: ReadonlyArray<string>;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const create = useAtomCommand(serverEnvironment.createSkill, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateSkill, { reportFailure: false });
  const editing = mode.kind === "edit" ? mode.skill : null;
  const [title, setTitle] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [instructions, setInstructions] = useState(editing?.instructions ?? "");
  const [attempted, setAttempted] = useState(false);
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const name = editing?.name ?? skillFolderName(title);
  const taken = refusedName === name || takenNames.some((other) => other.toLowerCase() === name);
  const nameMessage = skillNameMessage(name);
  const nameProblem =
    editing !== null
      ? undefined
      : title.trim() === ""
        ? gt`Give the skill a name.`
        : nameMessage !== undefined
          ? m(nameMessage)
          : taken
            ? gt`A skill with this name already exists.`
            : undefined;
  const descriptionProblem =
    description.trim() === "" ? gt`Describe when your agent should use this skill.` : undefined;
  const instructionsProblem =
    instructions.trim() === "" ? gt`Write the instructions your agent should follow.` : undefined;

  const submit = async () => {
    setAttempted(true);
    if (nameProblem ?? descriptionProblem ?? instructionsProblem) return;
    onSavingChange(true);
    setFailure(null);
    const values = { name, description: description.trim(), instructions };
    const result =
      editing === null
        ? await create({ environmentId, input: values })
        : await update({ environmentId, input: { ...values, revision: editing.revision } });
    onSavingChange(false);
    if (result._tag === "Failure") {
      if (skillsErrorReason(result.cause) === "name-taken") setRefusedName(name);
      else setFailure(formatSkillsError(result.cause, m));
      return;
    }
    toastManager.add({
      type: "success",
      title: editing === null ? gt`Skill created` : gt`Skill saved`,
    });
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {editing === null ? <T>Create a skill</T> : gt`Edit ${{ skill: editing.name }}`}
        </DialogTitle>
        <DialogDescription>
          {editing === null ? (
            <T>New skills are available in every project on this environment.</T>
          ) : (
            <T>Changes apply from the agent's next session.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <SkillField
            label={<T context="field label, what a skill is called">Name</T>}
            // A name in use shows at once; the rest waits for a try at saving.
            problem={attempted || (taken && title !== "") ? nameProblem : undefined}
            hint={
              editing !== null ? (
                <T>The name can't change after the skill is created.</T>
              ) : name === "" ? undefined : (
                <T>
                  Folder name:{" "}
                  <code dir="ltr">
                    <Var>{name}</Var>
                  </code>
                </T>
              )
            }
          >
            {(control) => (
              <Input
                {...control}
                value={title}
                disabled={saving || editing !== null}
                autoComplete="off"
                placeholder={gt`Code review`}
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </SkillField>
          <SkillField
            label={<T>When to use it</T>}
            problem={attempted ? descriptionProblem : undefined}
          >
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                value={description}
                maxLength={SKILL_DESCRIPTION_MAX_CHARS}
                disabled={saving}
                placeholder={gt`When I ask for a review of a change before it is merged.`}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </SkillField>
          <SkillField
            label={<T context="field label, what an agent should do">Instructions</T>}
            problem={attempted ? instructionsProblem : undefined}
          >
            {(control) => (
              <Textarea
                {...control}
                rows={8}
                value={instructions}
                maxLength={SKILL_INSTRUCTIONS_MAX_CHARS}
                disabled={saving}
                placeholder={gt`Explain step by step what your agent should do.`}
                onChange={(event) => setInstructions(event.target.value)}
              />
            )}
          </SkillField>
          {editing === null ? (
            <Collapsible>
              <CollapsibleTrigger
                type="button"
                className="group flex min-h-7 items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                <T>See the SKILL.md file</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <pre
                  dir="ltr"
                  className="mt-1 max-h-64 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere"
                >
                  {`---\nname: ${name}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${instructions.trim()}\n`}
                </pre>
              </CollapsiblePanel>
            </Collapsible>
          ) : null}
          {failure === null ? null : (
            <p role="alert" className="text-xs text-destructive-foreground">
              {failure}
            </p>
          )}
        </form>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={saving} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" form={formId} disabled={saving} aria-busy={saving}>
          {saving ? <Spinner size="sm" /> : null}
          {editing === null ? <T>Create skill</T> : <T>Save</T>}
        </Button>
      </DialogFooter>
    </>
  );
}

function SkillField({
  label,
  problem,
  hint,
  children,
}: {
  readonly label: ReactNode;
  readonly problem: string | undefined;
  readonly hint?: ReactNode;
  readonly children: (control: {
    readonly id: string;
    readonly "aria-invalid": boolean;
    readonly "aria-describedby": string;
  }) => ReactNode;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className="grid gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children({ id, "aria-invalid": problem !== undefined, "aria-describedby": noteId })}
      <div id={noteId} className="text-xs text-muted-foreground empty:hidden">
        {problem === undefined ? (
          hint
        ) : (
          <span role="alert" className="text-destructive-foreground">
            {problem}
          </span>
        )}
      </div>
    </div>
  );
}
