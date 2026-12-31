import { TEAM_GUIDE } from "@t3tools/client-runtime/team-guide";
import { T, useMessages } from "gt-react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

/** The advice the Maestro follows when it proposes a team. */
export function TeamGuideDialog({ onClose }: { readonly onClose: () => void }) {
  const m = useMessages();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-h-[85dvh] max-w-[640px]">
        <DialogHeader>
          <DialogTitle>
            <T>How to build a good team</T>
          </DialogTitle>
          <DialogDescription>
            <T>The Maestro follows the same advice when it proposes a change.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="max-w-[62ch] space-y-4">
            {TEAM_GUIDE.map(({ title, text }) => (
              <section key={title} className="space-y-1">
                <h3 className="text-sm font-semibold">{m(title)}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{m(text)}</p>
              </section>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose}>
            <T context="button, closes the dialog">Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
