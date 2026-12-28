import type {
  GitHubSkillFile,
  GitHubSkillLocation,
  GitHubSkillPreview,
} from "@t3tools/contracts/agentSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, plural, part, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FileTextIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { formatSkillsError, SKILL_RISK_LABELS } from "./skillsCopy";

type Choice = Extract<GitHubSkillPreview, { type: "choose" }>;
type Review = Extract<GitHubSkillPreview, { type: "skill" }>;
/** GitHub serves a fork's commits under the original repository's address too. */
const COMMIT_LINK = /\/(?:tree|blob)\/[0-9a-f]{7,40}(?:[/?#]|$)/i;
type FileView =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly text: string | undefined }
  | { readonly status: "failed"; readonly message: string };

export function SkillInstallDialog({
  environmentId,
  open,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const [installing, setInstalling] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !installing) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl" showCloseButton={!installing}>
        {open ? (
          <InstallSteps
            environmentId={environmentId}
            installing={installing}
            onInstallingChange={setInstalling}
            onClose={onClose}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function InstallSteps({
  environmentId,
  installing,
  onInstallingChange,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly installing: boolean;
  readonly onInstallingChange: (installing: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const inputId = useId();
  const problemId = useId();
  const preview = useAtomCommand(serverEnvironment.previewGitHubSkill, { reportFailure: false });
  const install = useAtomCommand(serverEnvironment.installGitHubSkill, { reportFailure: false });
  const [url, setUrl] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  /** The link being read. */
  const [reading, setReading] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const read = async (link: string) => {
    if (link.trim() === "") {
      setProblem(gt`Paste a github.com link to a public repository or folder.`);
      return;
    }
    setReading(link);
    setProblem(null);
    const result = await preview({ environmentId, input: { url: link.trim() } });
    setReading(null);
    if (result._tag === "Failure") setProblem(formatSkillsError(result.cause, m));
    else if (result.value.type === "choose") setChoice(result.value);
    else setReview(result.value);
  };
  const confirm = async ({ owner, repo, commit, path }: Review) => {
    onInstallingChange(true);
    setProblem(null);
    const result = await install({ environmentId, input: { owner, repo, commit, path } });
    onInstallingChange(false);
    if (result._tag === "Failure") {
      setProblem(formatSkillsError(result.cause, m));
      return;
    }
    toastManager.add({ type: "success", title: gt`Skill installed` });
    onClose();
  };
  const back = () => {
    setProblem(null);
    if (review !== null) setReview(null);
    else setChoice(null);
  };

  const failure =
    problem === null ? null : (
      <p id={problemId} role="alert" className="text-xs text-destructive-foreground">
        {problem}
      </p>
    );
  const footerStart =
    review === null && choice === null ? null : (
      <Button
        variant="ghost"
        disabled={installing || reading !== null}
        className="sm:me-auto"
        onClick={back}
      >
        <T context="returns to the previous step">Back</T>
      </Button>
    );

  if (review !== null) {
    return (
      <SkillReview
        environmentId={environmentId}
        review={review}
        // The link the user gave; a skill picked from a list has one T3 pinned itself.
        fromCommitLink={COMMIT_LINK.test(url)}
        installing={installing}
        failure={failure}
        footerStart={footerStart}
        onInstall={() => void confirm(review)}
        onClose={onClose}
      />
    );
  }

  if (choice !== null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            <T>Choose a skill</T>
          </DialogTitle>
          <DialogDescription>
            {gt`${{ repository: `${choice.owner}/${choice.repo}` }} has more than one skill.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="overflow-hidden rounded-lg border border-border *:not-first:border-t *:not-first:border-border/50">
            {choice.skills.map((skill) => (
              <li key={skill.path}>
                <button
                  type="button"
                  disabled={reading !== null}
                  aria-busy={reading === skill.url}
                  className="flex min-h-10 w-full cursor-pointer items-center gap-3 px-3 py-2 text-start text-sm outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64"
                  onClick={() => void read(skill.url)}
                >
                  <span dir="ltr" className="min-w-0 grow wrap-anywhere">
                    {skill.path === "" ? choice.repo : skill.path}
                  </span>
                  {reading === skill.url ? (
                    <Spinner size="sm" />
                  ) : (
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>
          {failure}
        </DialogPanel>
        <DialogFooter>
          {footerStart}
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Install a skill from GitHub</T>
        </DialogTitle>
        <DialogDescription>
          <T>You see every file before anything is installed.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          noValidate
          className="grid gap-1.5 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void read(url);
          }}
        >
          <label htmlFor={inputId} className="font-medium">
            <T>Link to the repository or folder</T>
          </label>
          <Input
            id={inputId}
            type="url"
            dir="ltr"
            value={url}
            autoComplete="off"
            spellCheck={false}
            disabled={reading !== null}
            placeholder="https://github.com/anthropics/skills"
            aria-invalid={problem !== null}
            aria-describedby={problem === null ? undefined : problemId}
            onChange={(event) => {
              setUrl(event.target.value);
              setProblem(null);
            }}
          />
          {failure}
        </form>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          form={formId}
          disabled={reading !== null}
          aria-busy={reading !== null}
        >
          {reading === null ? null : <Spinner size="sm" />}
          {reading === null ? <T>Continue</T> : <T>Looking for skills…</T>}
        </Button>
      </DialogFooter>
    </>
  );
}

/** A file's size, and whether it's one an agent could run. */
function FileFacts({ file }: { readonly file: GitHubSkillFile }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span dir="ltr">{formatBytes(file.size)}</span>
      {file.runnable ? (
        <span className="inline-flex items-center gap-1 text-foreground/85">
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-warning" />
          <T>Program or script</T>
        </span>
      ) : null}
    </span>
  );
}

function SkillReview({
  environmentId,
  review,
  fromCommitLink,
  installing,
  failure,
  footerStart,
  onInstall,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly review: Review;
  readonly fromCommitLink: boolean;
  readonly installing: boolean;
  readonly failure: ReactNode;
  readonly footerStart: ReactNode;
  readonly onInstall: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const readFile = useAtomCommand(serverEnvironment.previewGitHubSkillFile, {
    reportFailure: false,
  });
  const [selected, setSelected] = useState("SKILL.md");
  // A map, since a file can be called "constructor".
  const [views, setViews] = useState<ReadonlyMap<string, FileView>>(
    () => new Map([["SKILL.md", { status: "ready", text: review.skillFile }]]),
  );
  const { owner, repo, commit, path }: GitHubSkillLocation = review;
  const count = review.files.length;
  const size = formatBytes(review.files.reduce((total, file) => total + file.size, 0));

  const show = async (file: GitHubSkillFile) => {
    setSelected(file.path);
    const known = views.get(file.path);
    if (known !== undefined && known.status !== "failed") return;
    const set = (view: FileView) => setViews((current) => new Map(current).set(file.path, view));
    set({ status: "loading" });
    const result = await readFile({
      environmentId,
      input: { owner, repo, commit, path, file: file.path, sha: file.sha },
    });
    set(
      result._tag === "Failure"
        ? { status: "failed", message: formatSkillsError(result.cause, m) }
        : { status: "ready", text: result.value.text },
    );
  };
  const showPath = (filePath: string) => {
    const file = review.files.find((candidate) => candidate.path === filePath);
    if (file !== undefined) void show(file);
  };
  const view = views.get(selected);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Install ${{ skill: review.name }}?`}</DialogTitle>
        <DialogDescription>{review.description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span dir="ltr" className="wrap-anywhere">
            {[owner, repo, ...(path === "" ? [] : [path])].join("/")}
          </span>
          <span>
            {gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })} · ${{ size }}`}
          </span>
          <span className="inline-flex items-center gap-1">
            <T>Version</T>
            <code dir="ltr">{commit.slice(0, 7)}</code>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={isCopied ? gt`Copied` : gt`Copy the full version identifier`}
              onClick={() => copyToClipboard(commit)}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            </Button>
          </span>
        </div>
        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
          <p>
            <T>Nothing runs while it is installed. An agent may run these files later.</T>
          </p>
          {review.risks.length === 0 && !fromCommitLink ? null : (
            <ul className="mt-1.5 grid gap-1">
              {fromCommitLink ? (
                <li className="flex items-start gap-1.5">
                  <TriangleAlertIcon
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-warning"
                  />
                  <T>
                    This link points to one commit, which may come from someone else's copy of the
                    repository. Install it only if you trust who sent the link.
                  </T>
                </li>
              ) : null}
              {review.risks.map((risk) => (
                <li key={risk} className="flex items-start gap-1.5">
                  <TriangleAlertIcon
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-warning"
                  />
                  {m(SKILL_RISK_LABELS[risk])}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-[13rem_minmax(0,1fr)]">
          <div className="sm:hidden">
            <Select
              value={selected}
              onValueChange={(value) => {
                if (value !== null) showPath(value);
              }}
            >
              <SelectTrigger aria-label={gt`File to show`}>
                <SelectValue>
                  <span dir="ltr">{selected}</span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {review.files.map((file) => (
                  <SelectItem key={file.path} value={file.path}>
                    <span className="grid">
                      <span dir="ltr">{file.path}</span>
                      <FileFacts file={file} />
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <ul
            aria-label={gt`Files in this skill`}
            className="hidden max-h-80 content-start gap-0.5 overflow-y-auto sm:grid"
          >
            {review.files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  aria-current={file.path === selected ? "true" : undefined}
                  className={cn(
                    "flex min-h-7 w-full cursor-pointer items-start gap-1.5 rounded-md px-2 py-1 text-start text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    file.path === selected ? "bg-muted text-foreground" : "text-muted-foreground",
                  )}
                  onClick={() => void show(file)}
                >
                  <FileTextIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span className="grid min-w-0">
                    <span dir="ltr" className="wrap-anywhere">
                      {file.path}
                    </span>
                    <FileFacts file={file} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div
            role="region"
            aria-label={gt`Contents of ${{ file: selected }}`}
            tabIndex={0}
            className="h-80 min-w-0 overflow-auto rounded-lg border border-border bg-muted/20 p-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {view === undefined || view.status === "loading" ? (
              <span role="status" className="inline-flex items-center gap-2 text-muted-foreground">
                <Spinner size="sm" tone="muted" />
                <T>Loading the file…</T>
              </span>
            ) : view.status === "failed" ? (
              <div className="grid justify-items-start gap-2">
                <p role="alert">{view.message}</p>
                <Button size="sm" variant="outline" onClick={() => showPath(selected)}>
                  <T>Try again</T>
                </Button>
              </div>
            ) : view.text === undefined ? (
              <p className="text-muted-foreground">
                <T>This file isn't text, so it can't be shown here.</T>
              </p>
            ) : (
              <pre dir="ltr" className="font-mono whitespace-pre-wrap wrap-anywhere">
                {view.text}
              </pre>
            )}
          </div>
        </div>
        {review.nameTaken ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            <T>
              A skill with this name already exists on this environment. Remove it before installing
              this one.
            </T>
          </p>
        ) : null}
        {failure}
      </DialogPanel>
      <DialogFooter>
        {footerStart}
        <Button variant="outline" disabled={installing} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          disabled={installing || review.nameTaken || view?.status !== "ready"}
          aria-busy={installing}
          onClick={onInstall}
        >
          {installing ? <Spinner size="sm" /> : null}
          <T>Install skill</T>
        </Button>
      </DialogFooter>
    </>
  );
}
