import { useGT } from "gt-react";

/** What a command printed. */
export function CheckOutput(props: {
  readonly id: string;
  readonly command: string;
  readonly output: string;
}) {
  const gt = useGT();
  return (
    <pre
      id={props.id}
      dir="ltr"
      tabIndex={0}
      aria-label={gt`What ${{ command: props.command }} printed`}
      // What went wrong is at the end.
      ref={(element) => {
        if (element !== null) element.scrollTop = element.scrollHeight;
      }}
      className="my-1 max-h-60 overflow-auto rounded-md bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {props.output}
    </pre>
  );
}
