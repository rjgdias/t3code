import { FORK_HOME_DIRECTORY } from "@t3tools/shared/forkIdentity";

/**
 * The packaged app's data folder. A terminal or agent of the official app passes its own
 * `T3CODE_HOME` on, so its folder never counts as a choice.
 */
export function resolveForkHome(input: {
  readonly configured: string | undefined;
  readonly homeDirectory: string;
  readonly path: {
    readonly join: (...segments: string[]) => string;
    readonly relative: (from: string, to: string) => string;
  };
}): string {
  const { path, homeDirectory } = input;
  const configured = input.configured?.trim();
  return configured && path.relative(path.join(homeDirectory, ".t3"), configured) !== ""
    ? configured
    : path.join(homeDirectory, FORK_HOME_DIRECTORY);
}
