import { T } from "gt-react";
import { CloudOffIcon } from "lucide-react";

export const NotConnected = () => (
  <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
    <CloudOffIcon aria-hidden className="size-3.5 shrink-0" />
    <T>Not connected</T>
  </span>
);
