import { noteLinks } from "./noteLinks.ts";
import { linkedNoteName, makeLinkResolver, withoutBom, withoutCode } from "./noteText.ts";

const LINK_NAME_MAX_LENGTH = 400;

/** Whether a `[[link]]` can name the note: `#` starts a section, and brackets and `|` end the name. */
export const isLinkable = (path: string): boolean =>
  !/[#[\]|]/.test(path) && path.length <= LINK_NAME_MAX_LENGTH;

/**
 * Keeps every link on the note it opened before `from` became `to`: links to that note, the links
 * inside it, and links to other notes of the same name that would now open it instead. `paths` can
 * be from before or after the rename, so the update can be asked for again.
 */
export function makeRelinker(paths: Iterable<string>, from: string, to: string) {
  const oldPath = (path: string) => (path === to ? from : path);
  const newPath = (path: string) => (path === from ? to : path);
  const all = [...paths];
  const before = makeLinkResolver(all.map(oldPath));
  const after = makeLinkResolver(all.map(newPath));

  /** What `target` should name instead, or null when it can stay. */
  const retarget = (notePath: string, target: string): string | null => {
    const written = target.split("#")[0]!.trim();
    if (written === "") return null;
    const opened = before(target, oldPath(notePath));
    if (opened === null) return null;
    const wanted = newPath(opened);
    const source = newPath(notePath);
    if (after(target, source) === wanted) return null;
    const path = wanted.replace(/\.md$/i, "");
    const name = path.slice(path.lastIndexOf("/") + 1);
    const openedByName = before(name, oldPath(notePath));
    const short =
      !linkedNoteName(target).includes("/") &&
      after(name, source) === wanted &&
      // A name that opened another note would be taken for one of its links when asked again.
      (openedByName === null || newPath(openedByName) === wanted);
    const next = short ? name : path;
    if (!isLinkable(next)) return null;
    return `${next}${/\.md$/i.test(written) ? ".md" : ""}`;
  };

  return {
    retarget,
    /**
     * Changes only the names inside the brackets; every other character stays. All of the text stays
     * when `blocked`: the new name would break the note's frontmatter.
     */
    rewrite: (
      notePath: string,
      text: string,
    ): { readonly text: string; readonly links: number; readonly blocked: boolean } => {
      const body = withoutBom(text);
      let result = text.slice(0, text.length - body.length);
      let offset = 0;
      let links = 0;
      let blocked = false;
      for (const link of noteLinks(body, withoutCode(body))) {
        const next = retarget(notePath, link.target);
        if (next === null) continue;
        const written = link.write(next);
        blocked ||= written === null;
        result += body.slice(offset, link.targetIndex) + written;
        offset = link.targetIndex + link.nameLength;
        links += 1;
      }
      return { text: blocked ? text : result + body.slice(offset), links, blocked };
    },
  };
}
