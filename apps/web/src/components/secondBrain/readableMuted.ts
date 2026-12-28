// A theme can show its background image through this page, where the muted colors are too faint
// for excerpts, dates and paths. Mixed from the text color, they stay legible in every theme.
export const READABLE_MUTED =
  "[--contrast-muted-foreground:color-mix(in_oklab,var(--contrast-foreground)_78%,var(--background))] [--contrast-placeholder:var(--contrast-muted-foreground)]";
