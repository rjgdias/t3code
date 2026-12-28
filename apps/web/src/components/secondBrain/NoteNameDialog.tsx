import { T } from "gt-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

/** Asks for a note's name or path; `onSubmit` answers with why it was refused, or null. */
export function NoteNameDialog({
  title,
  description,
  initialName,
  action,
  onSubmit,
  onClose,
}: {
  readonly title: string;
  readonly description: string;
  readonly initialName: string;
  readonly action: string;
  readonly onSubmit: (name: string) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const inputId = useId();
  const errorId = useId();
  const [name, setName] = useState(initialName);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy || name.trim() === "") return;
    setBusy(true);
    setProblem(await onSubmit(name));
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
            <div className="flex flex-col gap-2 pt-1">
              <Label htmlFor={inputId}>
                <T>Note name</T>
              </Label>
              <Input
                id={inputId}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={name}
                aria-invalid={problem !== null}
                aria-describedby={problem === null ? undefined : errorId}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  setProblem(null);
                }}
              />
              {problem === null ? null : (
                <p id={errorId} role="alert" className="text-sm text-destructive-foreground">
                  {problem}
                </p>
              )}
            </div>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={busy || name.trim() === ""}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
