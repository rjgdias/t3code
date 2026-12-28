import { parseDiffFromFile } from "@pierre/diffs";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { useGT } from "gt-react";
import { useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { observeResize } from "../../lib/observeResize";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";

const SIDE_BY_SIDE_WIDTH = 900;

/** Two versions of a note, side by side where there is room. */
export function NoteDiff({
  path,
  before,
  after,
}: {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const [sideBySide, setSideBySide] = useState(false);
  // Line endings are not part of what the user compares.
  const plain = (text: string) => text.replace(/\r\n?/g, "\n");
  const fileDiff = parseDiffFromFile(
    // Notes are prose: some code themes draw Markdown's marks too faint to read.
    { name: path, contents: plain(before), lang: "text" },
    { name: path, contents: plain(after), lang: "text" },
  );
  return (
    <div
      ref={(element) =>
        element === null
          ? undefined
          : observeResize(element, ([entry]) =>
              setSideBySide((entry?.contentRect.width ?? 0) >= SIDE_BY_SIDE_WIDTH),
            )
      }
      role="region"
      aria-label={gt`Comparison of the two versions`}
      className="flex min-h-0 flex-1 flex-col [--diffs-fg-number-addition-override:var(--contrast-muted-foreground)] [--diffs-fg-number-deletion-override:var(--contrast-muted-foreground)]"
    >
      <StyledDiffCodeView
        key={fileContentRevision(`${before}\0${after}`)}
        className="min-h-0 flex-1 overflow-auto"
        items={[{ id: path, type: "diff", fileDiff }]}
        options={{
          theme,
          themeType: resolvedTheme,
          preferredHighlighter: PREFERRED_HIGHLIGHTER,
          disableFileHeader: true,
          overflow: "wrap",
          diffStyle: sideBySide ? "split" : "unified",
        }}
      />
    </div>
  );
}
