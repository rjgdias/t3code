import { T, useGT } from "gt-react";
import { CheckIcon, TriangleAlertIcon } from "lucide-react";

import { PageEmptyState } from "../PageEmptyState";
import { Button } from "../ui/button";
import {
  type CodeDiffTarget,
  CodeDiffPartial,
  CodeDiffTree,
  CodeDiffView,
  useCodeDiff,
} from "./CodeDiff";
import { CodeCentered } from "./CodeCentered";
import { CodeNote, type CodeSize, CodeSplit } from "./CodeSplit";

export function CodeChanges(props: {
  readonly target: CodeDiffTarget;
  readonly size: CodeSize;
  readonly file: string | null;
  readonly onFile: (file: string | null) => void;
  readonly onHistory: () => void;
  readonly onEditor: ((path: string) => void) | null;
}) {
  const gt = useGT();
  const diff = useCodeDiff(props.target, props.file, props.onFile);
  if (!diff.isLoaded) {
    return !diff.hasFailed ? (
      <CodeNote isLoading>
        <T>Reading the changes…</T>
      </CodeNote>
    ) : (
      <CodeCentered isError>
        <PageEmptyState
          icon={<TriangleAlertIcon />}
          title={gt`The repository could not be read`}
          description={gt`Nothing was changed in it.`}
        >
          <Button variant="outline" onClick={diff.query.refresh}>
            <T>Try again</T>
          </Button>
        </PageEmptyState>
      </CodeCentered>
    );
  }
  if (diff.entries.length === 0) {
    return (
      <CodeCentered>
        <PageEmptyState
          icon={<CheckIcon />}
          title={gt`Everything is committed`}
          description={gt`Files that change in this folder show up here, with what they were before.`}
        >
          <Button variant="outline" onClick={props.onHistory}>
            <T>See the history</T>
          </Button>
        </PageEmptyState>
      </CodeCentered>
    );
  }
  return (
    <>
      <CodeDiffPartial diff={diff} />
      <CodeSplit
        size={props.size}
        list={<CodeDiffTree diff={diff} />}
        listLabel={gt`Changed files`}
        contentLabel={gt`Changes`}
        isOpen={props.file !== null}
        onBack={() => props.onFile(null)}
      >
        <CodeDiffView diff={diff} onEditor={props.onEditor} />
      </CodeSplit>
    </>
  );
}
