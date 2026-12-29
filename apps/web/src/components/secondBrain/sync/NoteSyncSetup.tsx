import { matchingRepositories } from "@t3tools/client-runtime/second-brain-sync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  NoteRepository,
  NoteSyncPreview,
  NoteSyncState,
} from "@t3tools/contracts/secondBrainSync";
import { T, useGT } from "gt-react";
import { GlobeIcon, LockIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { secondBrainEnvironment } from "../../../state/secondBrain";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Radio, RadioGroup } from "../../ui/radio-group";
import { MoreCount, SkippedFiles, useWithheldName } from "./NoteSyncIssues";
import { useNoteSyncFailureText } from "./useNoteSyncFailure";

const LISTED_REPOSITORIES = 50;

/** The review can be longer than the window, and its button is always in sight. */
const scrollToFailure = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: "nearest" });

/** Links the notes folder to a repository: which one, what would happen, and then the link. */
export function NoteSyncSetup(props: {
  readonly environmentId: EnvironmentId;
  readonly state: NoteSyncState;
  readonly connected: boolean;
  readonly onClose: () => void;
}) {
  const { environmentId, state, connected, onClose } = props;
  const gt = useGT();
  const id = useId();
  const failureText = useNoteSyncFailureText();
  const known = state.link?.address ?? state.detected;
  const [kind, setKind] = useState<"create" | "existing">(known === null ? "create" : "existing");
  const [name, setName] = useState("second-brain");
  const [address, setAddress] = useState(known ?? "");
  // Apart from the address, so the list stays as it is once one of it is picked.
  const [typed, setTyped] = useState("");
  const [repositories, setRepositories] = useState<ReadonlyArray<NoteRepository> | null>(null);
  const [preview, setPreview] = useState<NoteSyncPreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const check = useAtomCommand(secondBrainEnvironment.syncPreview, { reportFailure: false });
  const list = useAtomCommand(secondBrainEnvironment.syncRepositories, { reportFailure: false });
  const value = (kind === "create" ? name : address).trim();
  const matching = matchingRepositories(repositories ?? [], typed);
  const shown = matching.slice(0, LISTED_REPOSITORIES);

  const review = async () => {
    if (busy || value === "") return;
    setBusy(true);
    setFailure(null);
    const result = await check({
      environmentId,
      input: kind === "create" ? { kind, name: value } : { kind, address: value },
    });
    setBusy(false);
    if (result._tag === "Success") setPreview(result.value);
    else {
      setFailure(failureText(result));
      field.current?.focus();
    }
  };
  const showRepositories = async () => {
    setBusy(true);
    setFailure(null);
    const result = await list({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Success") setRepositories(result.value.repositories);
    else setFailure(failureText(result));
  };

  if (preview !== null) {
    return (
      <NoteSyncReview
        environmentId={environmentId}
        preview={preview}
        connected={connected}
        onBack={() => setPreview(null)}
        onClose={onClose}
      />
    );
  }
  const inputId = `${id}-value`;
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void review();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Keep the notes in a repository</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            The same notes on every computer you use. On the next computer, link the same
            repository.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-5">
          {state.link !== null ? (
            <p className="text-sm">
              <T>Sync is off. The notes are still here and in the repository.</T>
            </p>
          ) : state.detected !== null ? (
            <p className="text-sm">
              <T>
                This notes folder already belongs to a repository. T3 Code can keep it in sync from
                now on.
              </T>
            </p>
          ) : null}
          <RadioGroup
            aria-label={gt`Which repository`}
            value={kind}
            onValueChange={(next) => {
              setKind(next === "create" ? "create" : "existing");
              setFailure(null);
            }}
          >
            <label className="flex cursor-pointer items-start gap-3 text-sm">
              <Radio value="create" className="mt-0.5" />
              <span>
                <span className="block font-medium">
                  <T>Create a private repository</T>
                </span>
                <span className="block text-muted-foreground">
                  <T>On your GitHub, from the notes in this folder.</T>
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 text-sm">
              <Radio value="existing" className="mt-0.5" />
              <span>
                <span className="block font-medium">
                  <T>Use one that exists</T>
                </span>
                <span className="block text-muted-foreground">
                  <T>Such as the one your other computer uses.</T>
                </span>
              </span>
            </label>
          </RadioGroup>
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>
              {kind === "create" ? <T>Repository name</T> : <T>Repository address</T>}
            </Label>
            <Input
              key={kind}
              ref={field}
              id={inputId}
              font="mono"
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={kind === "create" ? name : address}
              placeholder={kind === "create" ? "second-brain" : "https://github.com/you/notes"}
              aria-invalid={failure !== null || undefined}
              aria-describedby={failure === null ? undefined : `${id}-failure`}
              onChange={(event) => {
                const { value: next } = event.currentTarget;
                if (kind === "create") setName(next);
                else {
                  setAddress(next);
                  setTyped(next);
                }
                setFailure(null);
              }}
            />
            {failure === null ? null : (
              <p
                id={`${id}-failure`}
                role="alert"
                className="text-destructive-foreground text-sm wrap-anywhere"
              >
                {failure}
              </p>
            )}
          </div>
          {kind === "create" ? null : repositories === null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !connected}
              onClick={() => void showRepositories()}
            >
              <T>Choose from my GitHub</T>
            </Button>
          ) : (
            <div className="space-y-2">
              <p role="status" className="text-muted-foreground text-sm empty:hidden">
                {repositories.length === 0
                  ? gt`No repositories in this account yet.`
                  : shown.length === 0
                    ? gt`None of the repositories listed matches. You can still use a full address.`
                    : null}
              </p>
              {shown.length === 0 ? null : (
                <ul
                  aria-label={gt`Your repositories`}
                  className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border"
                >
                  {shown.map((repository) => (
                    <li key={repository.address}>
                      <button
                        type="button"
                        aria-pressed={repository.address === address}
                        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent"
                        onClick={() => {
                          setAddress(repository.address);
                          setFailure(null);
                        }}
                      >
                        <span className="min-w-0 flex-1 truncate" dir="ltr">
                          {repository.name}
                        </span>
                        <span className="shrink-0 text-muted-foreground text-xs">
                          {repository.visibility === "private"
                            ? gt({ context: "who can read a repository" })`Private`
                            : gt({ context: "who can read a repository" })`Public`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <MoreCount shown={shown.length} total={matching.length} />
            </div>
          )}
          <p className="text-muted-foreground text-xs">
            <T>
              If OneDrive or another program already syncs this folder, use only one of them, or
              notes can appear twice.
            </T>
          </p>
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={busy || !connected || value === ""}>
          {busy ? <T>Checking…</T> : <T>Continue</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}

function NoteSyncReview(props: {
  readonly environmentId: EnvironmentId;
  readonly preview: NoteSyncPreview;
  readonly connected: boolean;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const { environmentId, preview } = props;
  const gt = useGT();
  const id = useId();
  const nameOf = useWithheldName();
  const failureText = useNoteSyncFailureText();
  const connect = useAtomCommand(secondBrainEnvironment.syncConnect, { reportFailure: false });
  const [released, setReleased] = useState<ReadonlySet<string>>(() => new Set());
  const [accepted, setAccepted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isPrivate = preview.visibility === "private";
  const link = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const result = await connect({
      environmentId,
      input: {
        previewId: preview.id,
        released: [...released],
        acceptsVisibility: accepted,
      },
    });
    setBusy(false);
    // The dialog goes on as the panel of the new link.
    if (result._tag === "Failure") setFailure(failureText(result));
  };
  const rows = [
    { label: gt`Notes in this folder`, count: preview.here },
    ...(preview.kind === "create"
      ? []
      : [
          { label: gt`Notes in the repository`, count: preview.there },
          { label: gt`Equal on both sides`, count: preview.same },
          { label: gt`Joined into one`, count: preview.joined },
          { label: gt`Different, both versions kept`, count: preview.different },
        ]),
  ];
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void link();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Review before linking</T>
        </DialogTitle>
        <DialogDescription>
          <T>Nothing was changed yet. Linking deletes no note, here or in the repository.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-5 text-sm">
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 font-medium">
              {isPrivate ? (
                <LockIcon className="size-3.5 shrink-0" />
              ) : (
                <GlobeIcon className="size-3.5 shrink-0" />
              )}
              {preview.kind === "create" ? gt`New private repository` : gt`Repository`}
            </p>
            <p className="font-mono text-xs wrap-anywhere" dir="ltr">
              {preview.repository}
            </p>
            <p className="text-muted-foreground text-xs wrap-anywhere" dir="ltr">
              {preview.directory}
            </p>
          </div>
          <dl className="divide-y divide-border rounded-lg border border-border">
            {rows.map(({ label, count }) => (
              <div key={label} className="flex items-center justify-between gap-4 px-3 py-2">
                <dt>{label}</dt>
                <dd className="font-medium tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
          {isPrivate ? null : (
            <Alert variant="warning">
              <AlertTitle>
                {preview.visibility === "public"
                  ? gt`This repository is public`
                  : gt`T3 Code cannot tell who can read this repository`}
              </AlertTitle>
              <AlertDescription>
                <p>
                  {preview.visibility === "public"
                    ? gt`Anyone on the internet will be able to read your notes, and the versions already sent stay there even if you make it private later.`
                    : gt`Check on its site that it is private before you send your notes.`}
                </p>
                <label className="flex cursor-pointer items-center gap-2 text-foreground">
                  <Checkbox
                    checked={accepted}
                    onCheckedChange={(checked) => setAccepted(checked === true)}
                  />
                  {preview.visibility === "public" ? (
                    <T>I want these notes to be public</T>
                  ) : (
                    <T>I checked who can read it</T>
                  )}
                </label>
              </AlertDescription>
            </Alert>
          )}
          {preview.withheld.length > 0 ? (
            <fieldset className="space-y-2">
              <legend className="font-medium">
                <T>Notes that look like they hold a password or key</T>
              </legend>
              <p className="text-muted-foreground">
                <T>They stay on this computer unless you select them.</T>
              </p>
              <ul className="space-y-2">
                {preview.withheld.map((note) => (
                  <li key={note.id}>
                    <label className="flex cursor-pointer items-center gap-2 wrap-anywhere">
                      <Checkbox
                        checked={released.has(note.id)}
                        onCheckedChange={(checked) =>
                          setReleased((current) => {
                            const next = new Set(current);
                            if (checked === true) next.add(note.id);
                            else next.delete(note.id);
                            return next;
                          })
                        }
                      />
                      {nameOf(note)}
                    </label>
                  </li>
                ))}
              </ul>
              <MoreCount shown={preview.withheld.length} total={preview.withheldTotal} />
            </fieldset>
          ) : null}
          <SkippedFiles skipped={preview.skipped} total={preview.skippedTotal} />
          {failure === null ? null : (
            <p
              ref={scrollToFailure}
              id={`${id}-failure`}
              role="alert"
              className="text-destructive-foreground"
            >
              {failure}
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        {/* Not on the next button: a second Enter would link before the review is read. */}
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={props.onBack}>
          <T>Back</T>
        </Button>
        <Button type="submit" disabled={busy || !props.connected || (!isPrivate && !accepted)}>
          {busy ? (
            <T>Linking…</T>
          ) : preview.kind === "create" ? (
            <T>Create and sync</T>
          ) : (
            <T>Link and sync</T>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
