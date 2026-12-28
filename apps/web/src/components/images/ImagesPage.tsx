import { threadImagesToLoad } from "@t3tools/client-runtime/state/thread-images";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { THREAD_IMAGES_PAGE_SIZE, type ThreadImage } from "@t3tools/contracts/threadImages";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { DownloadIcon, ImageOffIcon, ImagesIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { isElectron } from "../../env";
import { formatBytes } from "../../lib/formatBytes";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { threadImagesEnvironment, useThreadImagesEnvironmentIds } from "../../state/threadImages";
import { textDirection } from "../../textDirection";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImageItem } from "../chat/ExpandedImagePreview";
import { type MediaActionSource, useMediaActions } from "../media/MediaActions";
import { PageEmptyState } from "../PageEmptyState";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const nameOf = (image: ThreadImage) => `${image.threadTitle || "image"}${image.extension}`;

function sourceOf(environmentId: EnvironmentId, image: ThreadImage): MediaActionSource {
  return {
    kind: "image",
    name: nameOf(image),
    src: null,
    asset: {
      environmentId,
      resource: { _tag: "attachment", attachmentId: image.attachmentId },
    },
  };
}

function ImageCard(props: {
  readonly environmentId: EnvironmentId;
  readonly image: ThreadImage;
  /** Its place in the list, which tells apart the images of one thread. */
  readonly number: number;
  readonly loadsItself: boolean;
  readonly onOpen: (item: ExpandedImageItem) => void;
}) {
  const gt = useGT();
  const { environmentId, image, number } = props;
  const [asked, setAsked] = useState(props.loadsItself);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const source = sourceOf(environmentId, image);
  const url = useAssetUrlState(environmentId, asked ? (source.asset?.resource ?? null) : null);
  const { save } = useMediaActions(source);
  const src = url._tag === "Success" ? url.url : null;
  const failed = url._tag === "Failure" || (src !== null && failedUrl === src);
  const title = image.threadTitle || gt`Untitled thread`;
  const download = async () => {
    try {
      await save();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not download the image`,
          description: error instanceof Error ? error.message : undefined,
        }),
      );
    }
  };
  return (
    <li className="flex min-w-0 list-none flex-col gap-1.5">
      <button
        type="button"
        aria-label={
          asked
            ? gt`Open image ${{ number }} from ${{ thread: title }}`
            : gt`Load image ${{ number }} from ${{ thread: title }}, ${{ size: formatBytes(image.sizeBytes) }}`
        }
        disabled={failed}
        onClick={() => {
          if (!asked) setAsked(true);
          else if (src !== null) props.onOpen({ src, name: nameOf(image), actionsSource: source });
        }}
        className="flex aspect-[4/3] w-full cursor-pointer items-center justify-center overflow-hidden rounded-lg border bg-muted text-xs text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
      >
        {failed ? (
          <span className="flex flex-col items-center gap-1">
            <ImageOffIcon aria-hidden className="size-5" />
            <T>Not available</T>
          </span>
        ) : !asked ? (
          <span className="flex flex-col items-center gap-1">
            <DownloadIcon aria-hidden className="size-5" />
            {gt`Load ${{ size: formatBytes(image.sizeBytes) }}`}
          </span>
        ) : src === null ? null : (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailedUrl(src)}
            className="size-full object-contain"
          />
        )}
      </button>
      <div className="flex min-w-0 items-center gap-1">
        <div className="min-w-0 flex-1 text-xs">
          <p className="truncate font-medium text-foreground" dir={textDirection(title)}>
            {title}
          </p>
          <p className="text-muted-foreground tabular-nums">
            <RelativeTime timestamp={image.addedAt} />
          </p>
        </div>
        <SharedTooltipTrigger
          label={gt`Go to thread`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Go to thread ${{ thread: title }}`}
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: image.threadId }}
                />
              }
            />
          }
        >
          <MessageSquareIcon />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={gt`Download image`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Download image ${{ number }} from ${{ thread: title }}`}
              onClick={() => void download()}
            />
          }
        >
          <DownloadIcon />
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

function ImagesPageRows(props: {
  readonly environmentId: EnvironmentId;
  readonly cursor: string | null;
  readonly pageIndex: number;
  /** Null once a later page is on screen. */
  readonly onMore: ((cursor: string) => void) | null;
  readonly onOpen: (item: ExpandedImageItem) => void;
}) {
  const gt = useGT();
  const { environmentId, cursor, onMore } = props;
  const page = useEnvironmentQuery(
    threadImagesEnvironment.list({ environmentId, input: cursor === null ? {} : { cursor } }),
  );
  if (page.data === null) {
    return page.error === null ? (
      <p role="status" className="py-6 text-center text-sm text-muted-foreground">
        <T>Loading images…</T>
      </p>
    ) : (
      <div role="alert" className="flex flex-col items-center gap-3 py-6 text-sm">
        <p>{page.error}</p>
        <Button size="sm" variant="outline" onClick={page.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    );
  }
  const { images, nextCursor } = page.data;
  const loadThemselves = threadImagesToLoad(images);
  if (images.length === 0 && cursor === null) {
    return (
      <div className="py-16">
        <PageEmptyState
          icon={<ImagesIcon />}
          title={gt`No images yet`}
          description={gt`Images you attach to a thread, and those its agent saves there, show up here.`}
        />
      </div>
    );
  }
  return (
    <>
      <ul className="m-0 grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-4 p-0">
        {images.map((image, index) => (
          <ImageCard
            key={image.attachmentId}
            environmentId={environmentId}
            image={image}
            number={props.pageIndex * THREAD_IMAGES_PAGE_SIZE + index + 1}
            loadsItself={loadThemselves.has(image.attachmentId)}
            onOpen={props.onOpen}
          />
        ))}
      </ul>
      {onMore !== null && nextCursor !== null ? (
        <div className="flex justify-center py-2">
          <Button size="sm" variant="outline" onClick={() => onMore(nextCursor)}>
            <T>Show more images</T>
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ImagesList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [cursors, setCursors] = useState<ReadonlyArray<string | null>>([null]);
  const [expanded, setExpanded] = useState<ExpandedImageItem | null>(null);
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both p-4 sm:p-6">
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {cursors.map((cursor, index) => (
          <ImagesPageRows
            key={cursor ?? "first"}
            environmentId={environmentId}
            cursor={cursor}
            pageIndex={index}
            onMore={index === cursors.length - 1 ? (next) => setCursors([...cursors, next]) : null}
            onOpen={setExpanded}
          />
        ))}
      </div>
      {expanded ? (
        <ExpandedImageDialog
          preview={{ images: [expanded], index: 0 }}
          onClose={() => setExpanded(null)}
        />
      ) : null}
    </div>
  );
}

export function ImagesPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/images" });
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const supportedIds = useThreadImagesEnvironmentIds();
  const primaryId = usePrimaryEnvironmentId();
  const supported = environments.filter(({ environmentId }) =>
    supportedIds.includes(environmentId),
  );
  const selected =
    supported.find(({ environmentId }) => environmentId === search.env) ??
    supported.find(({ environmentId }) => environmentId === primaryId) ??
    supported[0];
  return (
    <SidebarInset
      {...workspaceAreaProps("images", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Images breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Images</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {supported.length > 1 && selected ? (
            <Select
              value={selected.environmentId}
              onValueChange={(env) => {
                if (env !== null) void navigate({ to: "/images", search: { env } });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>{selected.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {supported.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </WorkspacePageHeader>
        {selected ? (
          <ImagesList key={selected.environmentId} environmentId={selected.environmentId} />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <PageEmptyState
              icon={<ImagesIcon />}
              title={gt`No environment here lists images`}
              description={gt`Connect one, or update T3 Code on it.`}
            />
          </div>
        )}
      </div>
    </SidebarInset>
  );
}
