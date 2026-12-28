import type { FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory, type EditorOptions } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { useRef, useState, type KeyboardEvent } from "react";

import { useTheme } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { isMacPlatform, randomUUID } from "../../lib/utils";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "../files/useEditableAfterHighlight";
import { isSaveChord } from "../workflows/WorkflowDefinitionEditor.logic";

const createEditor: EditorFactory<undefined, undefined> = (editorType, options, editStateKey) =>
  new Editor(editorType, options, editStateKey);

// Typing reaches the editor only once it has a caret, and focus alone does not give it one.
const EDITOR_OPTIONS: EditorOptions<"file", undefined, undefined> = {
  onAttach: (editor) => {
    requestAnimationFrame(() => editor.focus({ lineNumber: 1, preventScroll: true }));
  },
};

interface NoteEditorProps {
  readonly path: string;
  /** What the editor opens with. Mount it with a new `key` to replace the text. */
  readonly initialText: string;
  readonly onChange: (text: string) => void;
  readonly onSave: (text: string) => void;
}

function EditSurface({ path, initialText, onChange, onSave }: NoteEditorProps) {
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const [file] = useState<FileContents>(() => ({
    name: path,
    // As in the comparison: some code themes draw Markdown's marks too faint to read.
    lang: "text",
    contents: initialText,
    cacheKey: `second-brain:${path}:${randomUUID()}`,
  }));
  // A save chord right after a keystroke can arrive before the render that carries its text.
  const latestText = useRef(initialText);
  const { ready, onPostRender } = useEditableAfterHighlight(file);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!isSaveChord(event, isMacPlatform(navigator.platform))) return;
    event.preventDefault();
    if (!event.repeat) onSave(latestText.current);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <EditProvider createEditor={createEditor}>
        <Virtualizer
          className="min-h-0 flex-1 overflow-auto"
          config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
        >
          <File
            file={file}
            edit={ready}
            editorOptions={EDITOR_OPTIONS}
            onEditChange={({ file: next }) => {
              latestText.current = next.contents;
              onChange(next.contents);
            }}
            options={{
              disableFileHeader: true,
              overflow: "wrap",
              theme,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              themeType: resolvedTheme,
              onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
            }}
            className="min-h-full"
          />
        </Virtualizer>
      </EditProvider>
    </div>
  );
}

export function NoteEditor(props: NoteEditorProps) {
  return (
    <DiffWorkerPoolProvider>
      <EditSurface {...props} />
    </DiffWorkerPoolProvider>
  );
}
