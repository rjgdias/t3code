import type { ReactNode } from "react";

/** What a row leaves out of its summary: addresses, commands, folders and hashes. */
export function TechnicalDetails({
  id,
  items,
}: {
  readonly id?: string;
  readonly items: ReadonlyArray<{
    readonly key: string;
    readonly label: ReactNode;
    readonly value: ReactNode;
  }>;
}) {
  return (
    <dl id={id} className="grid gap-2 text-xs">
      {items.map(({ key, label, value }) => (
        <div key={key} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd dir="ltr" className="font-mono text-foreground/85 wrap-anywhere rtl:text-end">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
