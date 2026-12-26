// Splits CHANGELOG.md into its versions and entries. Two readers share it, so that
// they agree on what an entry is: scripts/changelog.mjs, which sizes a release by
// it, and the build of packages/codemod, which finds the version that each upgrade
// note came with (src/upgrade/versions.ts). It runs nothing when it's imported.

/** A line's text without emphasis, code marks and the closing `###`. */
export const plain = (text) =>
  text
    .replace(/[*_`]/g, "")
    .replace(/\s+#+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The changelog as sections, one per `## [<version>]` (`name` is the version,
 * or "unreleased", or "" for what stands above the first). A section holds
 * headings and blocks in their order; a block is an entry or a paragraph with
 * all its lines, so words that wrap over a line are still found. Nothing in a
 * code block is a heading.
 */
export function read(text) {
  const sections = [{ name: "", line: 1, first: "", rest: "", items: [] }];
  let block = null;
  let blank = true;
  let fence = null;
  for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
    const items = sections.at(-1).items;
    const at = index + 1;
    const mark = /^\s*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
    const heading = fence || mark ? null : /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line);
    if (heading) {
      block = null;
      const level = heading[1].length;
      const title = plain(heading[2]);
      const version =
        level === 2 && /^\[?v?(unreleased|\d+\.\d+\.\d+[^\]\s]*)\]?(.*)$/i.exec(title);
      if (version) {
        const name = version[1].toLowerCase();
        sections.push({ name, line: at, first: line.trimEnd(), rest: version[2], items: [] });
      } else {
        items.push({ type: "heading", line: at, level, first: line, text: title });
      }
    } else if (line.trim() === "" && !fence) {
      blank = true;
      continue;
    } else {
      const bullet = !fence && /^(?:[-*+]|\d+[.)])[ \t]/.test(line);
      if (!block || bullet || (blank && !fence && !/^\s/.test(line))) {
        const type = !bullet ? "text" : line.startsWith("- ") ? "entry" : "other bullet";
        block = { type, line: at, first: line, text: "" };
        items.push(block);
      }
      block.text += ` ${line}`;
    }
    if (mark && !fence) fence = { mark, line: at };
    else if (mark && mark.startsWith(fence.mark) && line.trim() === mark) fence = null;
    blank = false;
  }
  return { sections, openFence: fence?.line };
}
