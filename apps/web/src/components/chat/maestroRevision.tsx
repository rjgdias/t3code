import type { MaestroCards } from "@t3tools/client-runtime/maestro";
import type { MaestroPlanId } from "@t3tools/contracts/maestro";
import { type M, msg, part, plural } from "gt-react";
import { PencilIcon } from "lucide-react";
import { create } from "zustand";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** The plan the next message asks to change. */
export const useMaestroRevision = create<{ readonly planId: MaestroPlanId | null }>(() => ({
  planId: null,
}));

/** Says which plan the next message is about, until another takes its place. */
export function maestroRevisionBannerItems(
  cards: MaestroCards | null,
  planId: MaestroPlanId | null,
  m: M,
): ReadonlyArray<ComposerBannerStackItem> {
  const plan = cards?.plans.find(({ id, status }) => id === planId && status === "pending");
  if (plan === undefined) return [];
  const count = plan.jobs.length;
  return [
    {
      id: `maestro-revision:${plan.id}`,
      variant: "info",
      icon: <PencilIcon />,
      title: m(
        msg`${plural({ count }, { one: part`Changing the plan with ${{ count }} job`, other: part`Changing the plan with ${{ count }} jobs` })}`,
      ),
      description: m(msg("Say what should be different. The new plan replaces this one.")),
      dismissLabel: m(msg("Stop changing the plan")),
      onDismiss: () => useMaestroRevision.setState({ planId: null }),
    },
  ];
}
