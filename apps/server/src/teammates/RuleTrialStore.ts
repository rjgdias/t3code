import { isRuleTrialOver, RuleTrial, RuleTrialDecideInput } from "@t3tools/contracts/ruleTrial";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type FactoryFile, factoryList, makeFactoryFile } from "./factoryFile.ts";
import { TrialWork } from "./PairStore.ts";

/** A trial, and what it was settled with when the user started it. */
export const StoredRuleTrial = Schema.Struct({
  ...RuleTrial.fields,
  setup: Schema.NullOr(
    Schema.Struct({
      /** The principles with and without the rule. Null for no note at all. */
      with: Schema.NullOr(Schema.String),
      without: Schema.NullOr(Schema.String),
      /** The note both were made from. The user's choice is written only onto this one. */
      revision: Schema.NullOr(Schema.String),
      rules: TrialWork.fields.rules,
      people: TrialWork.fields.people,
      tasks: Schema.Array(
        Schema.Struct({ id: Schema.String, base: Schema.String, text: Schema.String }),
      ),
    }),
  ),
  choice: Schema.NullOr(RuleTrialDecideInput.fields.choice),
});
export type StoredRuleTrial = typeof StoredRuleTrial.Type;

export interface RuleTrialData {
  /** Oldest first. */
  readonly ruleTrials: ReadonlyArray<StoredRuleTrial>;
}

export class RuleTrialStore extends Context.Service<RuleTrialStore, FactoryFile<RuleTrialData>>()(
  "t3/teammates/RuleTrialStore",
) {}

export const layer = Layer.effect(
  RuleTrialStore,
  makeFactoryFile("rule-trials", {
    ruleTrials: factoryList(StoredRuleTrial, {
      idOf: ({ id }) => id,
      isOpen: (trial) => !isRuleTrialOver(trial),
      max: 30,
    }),
  }),
);
