import { type ReactNode, type Ref, useId } from "react";

/** A titled part of a teammate's page. `headingRef` takes the focus when what held it goes away. */
export function PageSection({
  title,
  count,
  description,
  action,
  headingRef,
  children,
}: {
  readonly title: string;
  readonly count?: number | undefined;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly headingRef?: Ref<HTMLHeadingElement>;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64 space-y-0.5">
          <h2
            ref={headingRef}
            id={titleId}
            tabIndex={-1}
            className="flex items-baseline gap-2 rounded-sm text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {title}
            {count === undefined || count === 0 ? null : (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {count}
              </span>
            )}
          </h2>
          {description === undefined ? null : (
            <p className="max-w-[75ch] text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {action === undefined ? null : (
          <div className="flex shrink-0 flex-wrap gap-2">{action}</div>
        )}
      </div>
      {children}
    </section>
  );
}

/** What an empty part is for, with a way to start. */
export function PageSectionEmpty({
  children,
  action,
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4">
      <p className="max-w-[75ch] text-sm text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}
