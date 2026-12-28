import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { ThemeAppearance } from "../../themePalette";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** Says why nothing changed on screen when a theme was picked for the mode that is not showing. */
export function notifyThemeWaitsForMode(
  m: MessageResolver,
  label: string,
  mode: ThemeAppearance,
  useNow: () => void,
): void {
  toastManager.add(
    stackedThreadToast({
      type: "info",
      title:
        mode === "dark"
          ? m(msg`${{ label }} will be used in dark mode.`)
          : m(msg`${{ label }} will be used in light mode.`),
      actionProps: {
        children: m(msg("Use now")),
        onClick: useNow,
      },
    }),
  );
}
