import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SECOND_BRAIN_LIST_PAGE_SIZE } from "@t3tools/contracts/secondBrain";
import { noteTagKey } from "@t3tools/shared/noteTags";
import { foldSearchText } from "@t3tools/shared/path";
import { T, part, plural, useGT } from "gt-react";
import { noteFolder } from "@t3tools/client-runtime/second-brain";
import { ChevronRightIcon, FileTextIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import { useQueryFailureText } from "./useSecondBrainFailure";

export const NOTE_ROW =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-start text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground";

interface NoteListProps {
  readonly environmentId: EnvironmentId;
  readonly selected: string | undefined;
  readonly onOpen: (path: string) => void;
  /** Shows only the notes with this tag. */
  readonly tag?: string | undefined;
}

function FolderPage({
  folder,
  offset,
  depth,
  ...props
}: NoteListProps & {
  readonly folder: string;
  readonly offset: number;
  readonly depth: number;
}) {
  const gt = useGT();
  const failureText = useQueryFailureText();
  const [more, setMore] = useState(false);
  const page = useEnvironmentQuery(
    secondBrainEnvironment.list({
      environmentId: props.environmentId,
      input: { folder, offset, ...(props.tag === undefined ? {} : { tag: props.tag }) },
    }),
  );
  const indent = { paddingInlineStart: `${0.5 + depth * 0.875}rem` };
  if (page.data === null) {
    return (
      <li className="px-2 py-2 text-sm text-muted-foreground" style={indent}>
        {page.error === null ? (
          <span role="status">
            <T>Loading notes…</T>
          </span>
        ) : (
          <span role="alert">{failureText(page)}</span>
        )}
      </li>
    );
  }
  const next = offset + SECOND_BRAIN_LIST_PAGE_SIZE;
  return (
    <>
      {page.data.entries.map((entry) =>
        entry.kind === "folder" ? (
          <Folder key={`folder:${entry.path}`} {...props} {...entry} depth={depth} />
        ) : (
          <li key={entry.path}>
            <button
              type="button"
              data-row={entry.path}
              className={cn(NOTE_ROW, "h-10")}
              style={indent}
              aria-current={entry.path === props.selected ? "page" : undefined}
              onClick={() => props.onOpen(entry.path)}
            >
              <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span dir="auto" className="min-w-0 truncate">
                {entry.title}
              </span>
              {props.tag === undefined ? null : (
                <span dir="auto" className="min-w-0 truncate text-xs text-muted-foreground">
                  {noteFolder(entry.path)}
                </span>
              )}
            </button>
          </li>
        ),
      )}
      {next >= page.data.total ? null : more ? (
        <FolderPage {...props} folder={folder} offset={next} depth={depth} />
      ) : (
        <li style={indent}>
          <Button size="sm" variant="ghost" onClick={() => setMore(true)}>
            {gt`Show more (${{ count: page.data.total - next }})`}
          </Button>
        </li>
      )}
    </>
  );
}

function Folder({
  path,
  name,
  depth,
  ...props
}: NoteListProps & { readonly path: string; readonly name: string; readonly depth: number }) {
  const holdsSelected = props.selected?.startsWith(`${path}/`) ?? false;
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? holdsSelected;
  return (
    <li>
      <button
        type="button"
        className={cn(NOTE_ROW, "h-10 font-medium")}
        style={{ paddingInlineStart: `${0.5 + depth * 0.875}rem` }}
        aria-expanded={open}
        onClick={() => setToggled(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform rtl:-scale-x-100",
            open && "rotate-90 rtl:rotate-90",
          )}
        />
        <span dir="auto" className="min-w-0 truncate">
          {name}
        </span>
      </button>
      {open ? (
        <ul>
          <FolderPage {...props} folder={path} offset={0} depth={depth + 1} />
        </ul>
      ) : null}
    </li>
  );
}

function SearchResults({ query, ...props }: NoteListProps & { readonly query: string }) {
  const gt = useGT();
  const failureText = useQueryFailureText();
  const search = useEnvironmentQuery(
    secondBrainEnvironment.search({
      environmentId: props.environmentId,
      input: { query, ...(props.tag === undefined ? {} : { tag: props.tag }) },
    }),
  );
  const result = search.data;
  return (
    <>
      <p role="status" className="px-2 pb-1 text-xs text-muted-foreground">
        {result === null ? (
          search.error === null ? (
            <T>Searching…</T>
          ) : (
            failureText(search)
          )
        ) : result.partial ? (
          <T>Some notes could not be read yet, so results can be missing.</T>
        ) : result.matches.length === 0 ? (
          <T>No notes match. Try fewer or different words.</T>
        ) : result.truncated ? (
          <T>Showing the first matches. Add words to narrow them.</T>
        ) : (
          gt`${plural({ count: result.matches.length }, { one: part`${{ count: result.matches.length }} note found`, other: part`${{ count: result.matches.length }} notes found` })}`
        )}
      </p>
      <ul>
        {result?.matches.map((match) => (
          <li key={match.path}>
            <button
              type="button"
              data-row={match.path}
              className={cn(NOTE_ROW, "min-h-14 py-1.5")}
              aria-current={match.path === props.selected ? "page" : undefined}
              onClick={() => props.onOpen(match.path)}
            >
              <span className="min-w-0 flex-1">
                <span dir="auto" className="block truncate">
                  {match.title}
                </span>
                <span dir="auto" className="line-clamp-2 text-xs text-muted-foreground">
                  {match.excerpt ?? match.path}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

const TOP_TAGS = 5;

function NoteTags({
  environmentId,
  tag,
  onTag,
}: Pick<NoteListProps, "environmentId" | "tag"> & {
  readonly onTag: (tag: string | undefined) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const { data } = useEnvironmentQuery(secondBrainEnvironment.tags({ environmentId, input: {} }));
  const tags = data?.tags ?? [];
  if (tag !== undefined) {
    const count = tags.find(({ name }) => noteTagKey(name) === noteTagKey(tag))?.count;
    return (
      <div className="shrink-0 px-3 pb-2">
        <Button
          size="sm"
          variant="secondary"
          className="max-w-full"
          aria-label={gt`Stop filtering by the tag ${{ tag }}`}
          onClick={() => onTag(undefined)}
        >
          <span dir="auto" className="min-w-0 truncate">
            #{tag}
          </span>
          {count === undefined ? null : (
            <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
          )}
          <XIcon />
        </Button>
      </div>
    );
  }
  if (tags.length === 0) return null;
  const wanted = foldSearchText(query.trim().replace(/^#/, ""));
  const matches = all
    ? tags.filter(({ name }) => foldSearchText(name).includes(wanted))
    : tags.slice(0, TOP_TAGS);
  return (
    <section aria-label={gt`Tags`} className="flex max-h-2/5 shrink-0 flex-col px-3 pb-2">
      <button
        type="button"
        className={cn(NOTE_ROW, "h-8 text-xs font-medium text-muted-foreground")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 rtl:-scale-x-100", open && "rotate-90 rtl:rotate-90")}
        />
        <T>Tags</T>
      </button>
      {open ? (
        <>
          {all ? (
            <InputGroup>
              <InputGroupInput
                type="search"
                maxLength={100}
                aria-label={gt`Search tags`}
                placeholder={gt`Search tags`}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </InputGroup>
          ) : null}
          <ScrollArea className="min-h-0 flex-1">
            <ul>
              {matches.map(({ name, count }) => (
                <li key={name}>
                  <button type="button" className={cn(NOTE_ROW, "h-8")} onClick={() => onTag(name)}>
                    <span dir="auto" className="min-w-0 flex-1 truncate">
                      #{name}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                  </button>
                </li>
              ))}
            </ul>
          </ScrollArea>
          {tags.length > TOP_TAGS ? (
            <div>
              <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
                {all ? <T>Show fewer</T> : gt`Show all (${{ count: tags.length }})`}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function NoteList({
  onTag,
  ...props
}: NoteListProps & {
  /** Missing for a server that does not index tags. */
  readonly onTag: ((tag: string | undefined) => void) | null;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const settled = useDebouncedValue(query.trim(), 120);
  const wanted = query.trim() === "" ? "" : settled;
  return (
    <>
      <div className="shrink-0 px-3 pb-2">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            maxLength={200}
            aria-label={gt`Search notes`}
            placeholder={gt`Search notes`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </InputGroup>
      </div>
      {onTag === null ? null : (
        <NoteTags environmentId={props.environmentId} tag={props.tag} onTag={onTag} />
      )}
      <ScrollArea className="min-h-0 flex-1">
        <nav aria-label={gt`Notes`} className="px-2 pb-4">
          {wanted === "" ? (
            <ul>
              <FolderPage key={props.tag} {...props} folder="" offset={0} depth={0} />
            </ul>
          ) : (
            <SearchResults {...props} query={wanted} />
          )}
        </nav>
      </ScrollArea>
    </>
  );
}
