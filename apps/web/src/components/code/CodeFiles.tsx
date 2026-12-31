import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CodeNote, type CodeSize, CodeSplit, CodeStrip } from "./CodeSplit";

export function CodeFiles(props: {
  readonly project: EnvironmentProject;
  readonly size: CodeSize;
  readonly file: string | null;
  readonly onFile: (file: string | null) => void;
  readonly onEditor: ((path: string) => void) | null;
  /** Another value reads the folders again. */
  readonly revision: number;
}) {
  const gt = useGT();
  const { project, file } = props;
  const [revealId, setRevealId] = useState(0);
  return (
    <CodeSplit
      size={props.size}
      list={
        <FileBrowserPanel
          environmentId={project.environmentId}
          cwd={project.workspaceRoot}
          projectName={project.title}
          selectedPath={file}
          selectedPathRevealId={revealId}
          onOpenFile={(path) => {
            setRevealId((current) => current + 1);
            props.onFile(path);
          }}
          workspaceMutationId={String(props.revision)}
        />
      }
      listLabel={gt`Files`}
      contentLabel={gt({ context: "one file of a project" })`File`}
      isOpen={file !== null}
      onBack={() => props.onFile(null)}
    >
      {file === null ? (
        <CodeNote>
          <T>Choose a file to read</T>
        </CodeNote>
      ) : (
        <FileContents
          key={file}
          project={project}
          file={file}
          onClose={() => props.onFile(null)}
          onEditor={props.onEditor}
        />
      )}
    </CodeSplit>
  );
}

function FileContents(props: {
  readonly project: EnvironmentProject;
  readonly file: string;
  readonly onClose: () => void;
  readonly onEditor: ((path: string) => void) | null;
}) {
  const { project, file, onEditor } = props;
  const query = useProjectFileQuery(project.environmentId, project.workspaceRoot, file);
  const openInEditor =
    onEditor === null ? null : (
      <Button size="sm" variant="outline" onClick={() => onEditor(file)}>
        <T>Open in editor</T>
      </Button>
    );
  const { data, readError } = query;
  return (
    <>
      <h2 className="shrink-0 border-b border-border/60 px-4 py-2.5 text-sm font-semibold">
        <SharedTooltipTrigger
          label={file}
          render={<span dir="ltr" className="block truncate text-start" />}
        >
          {file}
        </SharedTooltipTrigger>
      </h2>
      {data !== null ? (
        <>
          {data.truncated ? (
            <CodeStrip>
              <T>Showing only the start of the file.</T>
            </CodeStrip>
          ) : null}
          {data.truncated && openInEditor !== null ? (
            <div className="shrink-0 px-4 py-2">{openInEditor}</div>
          ) : null}
          {data.contents === "" ? (
            <CodeNote>
              <T>This file is empty</T>
            </CodeNote>
          ) : (
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
              <ReadOnlySourcePreview name={file} text={data.contents} />
            </div>
          )}
        </>
      ) : query.isPending ? (
        <CodeNote isLoading>
          <T>Reading the file…</T>
        </CodeNote>
      ) : readError?.failure === "binary_file" ? (
        <CodeNote>
          <T>This file is not text</T>
          {openInEditor}
        </CodeNote>
      ) : readError !== null || query.error !== null ? (
        <CodeNote isError>
          {isGone(readError) ? (
            <T>This file no longer exists</T>
          ) : (
            <T>This file could not be read.</T>
          )}
          {isGone(readError) ? (
            <Button size="sm" variant="outline" onClick={props.onClose}>
              <T>Back to the list</T>
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={query.refresh}>
              <T>Try again</T>
            </Button>
          )}
        </CodeNote>
      ) : null}
    </>
  );
}

/** A folder took its place, or its path leads nowhere. */
const isGone = (error: ReturnType<typeof useProjectFileQuery>["readError"]) =>
  error?.failure === "path_not_file" || error?.operation === "realpath-target";
