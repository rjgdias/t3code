import type { ReactNode } from "react";

export const CodeCentered = (props: {
  readonly isError?: boolean;
  readonly children: ReactNode;
}) => (
  <div
    role={props.isError ? "alert" : undefined}
    className="flex min-h-0 flex-1 items-center justify-center scrollbar-gutter-both overflow-auto p-6"
  >
    {props.children}
  </div>
);
