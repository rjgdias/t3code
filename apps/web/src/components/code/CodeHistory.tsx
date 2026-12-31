import type { ProjectCodeCommit, ProjectCodeOverview } from "@t3tools/contracts/projectCode";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useCommitPages } from "../../state/projectCode";
import { textDirection } from "../../textDirection";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CodeDiffPane } from "./CodeDiff";
import { CodeRow } from "./CodeRow";
import { CodeNote, type CodeSize, CodeSplit } from "./CodeSplit";

export function CodeHistory(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly overview: Extract<ProjectCodeOverview, { readonly _tag: "ready" }>;
  readonly size: CodeSize;
  readonly commit: string | null;
  readonly file: string | null;
  readonly onCommit: (sha: string | null) => void;
  readonly onFile: (file: string) => void;
  readonly onEditor: ((path: string) => void) | null;
}) {
  const gt = useGT();
  const { commit, environmentId } = props;
  const history = useCommitPages(environmentId, props.projectId);
  // Where the last "Load more" began: the first commit it brings takes the focus.
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const { commits } = history;
  const open = commits.find(({ sha }) => sha === commit) ?? null;
  const list =
    commits.length === 0 ? (
      history.hasFailed ? (
        <CodeNote isError>
          <T>The history could not be read.</T>
          <Button size="sm" variant="outline" onClick={history.loadMore}>
            <T>Try again</T>
          </Button>
        </CodeNote>
      ) : history.isLoaded ? (
        <CodeNote>
          <T>This branch has no commits yet</T>
        </CodeNote>
      ) : (
        <CodeNote isLoading>
          <T>Reading the history…</T>
        </CodeNote>
      )
    ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ol className="m-0 p-0">
          {commits.map((one, index) => (
            <CodeRow
              key={one.sha}
              isOpen={one.sha === commit}
              takesFocus={index === focusAt}
              title={
                <span dir={textDirection(one.subject)}>{one.subject || one.sha.slice(0, 7)}</span>
              }
              detail={
                <>
                  <span className="truncate" dir="auto">
                    {one.author}
                  </span>
                  <span className="ms-auto shrink-0 tabular-nums">
                    <RelativeTime timestamp={one.committedAt} />
                  </span>
                </>
              }
              onOpen={() => props.onCommit(one.sha)}
            />
          ))}
        </ol>
        {history.hasFailed ? (
          <p role="alert" className="px-4 pt-3 text-xs text-muted-foreground">
            <T>The next commits could not be read.</T>
          </p>
        ) : null}
        {history.hasMore ? (
          <div className="px-4 py-3">
            <Button
              size="sm"
              variant="outline"
              // A disabled button would drop the focus before the new commits can take it.
              aria-disabled={history.isLoading || undefined}
              onClick={() => {
                if (history.isLoading) return;
                setFocusAt(commits.length);
                history.loadMore();
              }}
            >
              {history.isLoading ? (
                <T>Loading…</T>
              ) : history.hasFailed ? (
                <T>Try again</T>
              ) : (
                <T context="button, more commits of the history">Load more</T>
              )}
            </Button>
          </div>
        ) : null}
      </div>
    );
  return (
    <CodeSplit
      size={props.size}
      list={list}
      listLabel={gt`Commits`}
      contentLabel={gt({ context: "a git commit" })`Commit`}
      isOpen={commit !== null}
      onBack={() => props.onCommit(null)}
    >
      {commit === null ? (
        commits.length === 0 ? null : (
          <CodeNote>
            <T>Choose a commit to see what it changed.</T>
          </CodeNote>
        )
      ) : (
        <>
          <CommitHeading sha={commit} commit={open} />
          <CodeDiffPane
            key={commit}
            target={{ environmentId, cwd: props.overview.workspaceRoot, commit }}
            size={props.size}
            file={props.file}
            onFile={props.onFile}
            onEditor={props.onEditor}
            loading={
              <CodeNote isLoading>
                <T>Reading the changes…</T>
              </CodeNote>
            }
            empty={
              <CodeNote>
                {open?.isMerge ? (
                  <T>Merge commit, with no changes of its own</T>
                ) : (
                  <T>This commit changes no files</T>
                )}
              </CodeNote>
            }
            renderError={(retry) => (
              <CodeNote isError>
                {open === null ? (
                  <T>This commit is no longer on the branch</T>
                ) : props.overview.isPartialClone ? (
                  <T>This machine does not have the contents of this commit.</T>
                ) : (
                  <T>The changes could not be read.</T>
                )}
                {open === null ? (
                  <Button size="sm" variant="outline" onClick={() => props.onCommit(null)}>
                    <T>Back to the list</T>
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={retry}>
                    <T>Try again</T>
                  </Button>
                )}
              </CodeNote>
            )}
          />
        </>
      )}
    </CodeSplit>
  );
}

function CommitHeading(props: { readonly sha: string; readonly commit: ProjectCodeCommit | null }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { sha, commit } = props;
  const short = sha.slice(0, 7);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="shrink-0 border-b border-border/60 px-4 py-3">
      <h2
        dir={textDirection(commit?.subject ?? "")}
        className="max-h-24 overflow-y-auto text-sm font-semibold wrap-break-word"
      >
        {commit?.subject || gt`Commit ${{ sha: short }}`}
      </h2>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {commit === null ? null : (
          <>
            <span dir="auto">{commit.author}</span>
            <time dateTime={commit.committedAt}>
              {new Date(commit.committedAt).toLocaleString(locale, {
                dateStyle: "long",
                timeStyle: "short",
              })}
            </time>
          </>
        )}
        <span className="flex items-center gap-1">
          <span dir="ltr" className="font-mono">
            {short}
          </span>
          <SharedTooltipTrigger
            label={isCopied ? gt`Copied` : gt`Copy the commit's full id`}
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={isCopied ? gt`Copied` : gt`Copy the commit's full id`}
                onClick={() => copyToClipboard(sha)}
              />
            }
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
          </SharedTooltipTrigger>
        </span>
      </div>
    </div>
  );
}
