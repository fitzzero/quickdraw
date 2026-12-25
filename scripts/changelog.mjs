// Reads CHANGELOG.md for scripts/auto-release.sh: how big the next release is,
// and whether every entry stands where the release and its readers find it.
//
//   node scripts/changelog.mjs next <version>  <version> is out: prints `minor`
//                                              or `patch` for the release after it
//   node scripts/changelog.mjs own <version>   <version> is not out yet and ships
//                                              as it is: prints nothing
//
// It exits 1 with the reasons on stderr when it refuses. And for CI's template
// job, which asks whether a change that breaks an app says so:
//
//   node scripts/changelog.mjs declares <version> <commit>
//
// prints the entries under `### Behavior changes` and `### Breaking changes` that
// are not released yet and that <commit> does not have. It refuses nothing.
//
// <version> is the one the four packages are at. The rule is in
// docs/releasing.md. What it can't read is never a patch without a word: words
// that announce a change for apps either count or stop the release, because a
// version can't be taken back.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const RULE = "docs/releasing.md";
// Words that announce a change for apps, wherever they stand.
const SAYS_BREAKING = /\bbreaking\b/i;
const SAYS_BEHAVIOR =
  /\bbehaviou?r(?:s|al)?[\s-]+chang|\bchang(?:e[sd]?|ing)\s+(?:(?:in|of|to)\s+)?(?:the\s+)?behaviou?r/i;
const says = (text) => SAYS_BREAKING.test(text) || SAYS_BEHAVIOR.test(text);
// Headings that say something changes, and not whether it does for an app.
const UNCLEAR = /^(?:upgrad|remov(?:ed|al)|change[ds]\b|deprecat|migrat)/i;

/** A line's text without emphasis, code marks and the closing `###`. */
const plain = (text) =>
  text
    .replace(/[*_`]/g, "")
    .replace(/\s+#+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

/** What a heading decides, or null for nothing. Only a `###` picks a version. */
function kindOf(level, text) {
  if (UNCLEAR.test(text)) return "unclear";
  if (level !== 3) return null;
  if (/^behaviou?r/i.test(text)) return SAYS_BREAKING.test(text) ? null : "behavior";
  return /^breaking/i.test(text) ? "breaking" : null;
}

/**
 * The changelog as sections, one per `## [<version>]` (`name` is the version,
 * or "unreleased", or "" for what stands above the first). A section holds
 * headings and blocks in their order; a block is an entry or a paragraph with
 * all its lines, so words that wrap over a line are still found. Nothing in a
 * code block is a heading.
 */
function read(text) {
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

const isBlock = (item) => item.type !== "heading";

/**
 * Sorts a section: the entries under the headings that decide, `unclear`, what
 * stands under one that says something changes and decides nothing, and
 * `stray`, what announces a change for apps and stands anywhere else.
 */
function sort(section) {
  const found = { behavior: [], breaking: [], unclear: [], stray: [] };
  const { items } = section;
  // An entry counts under the nearest `###`, also below a `####` in it.
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (isBlock(item)) {
      if (says(plain(item.text))) found.stray.push(item);
      continue;
    }
    const kind = kindOf(item.level, item.text);
    if (!kind && !says(item.text)) continue;
    let end = i + 1;
    while (end < items.length && (isBlock(items[end]) || items[end].level > item.level)) end++;
    const below = items.slice(i + 1, end);
    i = end - 1;
    if (kind === "behavior") {
      const entries = below.filter((it) => it.type === "entry");
      found.behavior.push(...entries);
      const breaking = below.filter((it) => !isBlock(it) && SAYS_BREAKING.test(it.text));
      if (below.length > 0 && entries.length === 0) found.stray.push(item, ...below);
      else found.stray.push(...breaking);
    } else if (kind === "breaking") {
      found.breaking.push(...below);
    } else if (below.length > 0) {
      found[kind ?? "stray"].push(item, ...below);
    }
  }
  if (says(section.rest)) found.stray.push(section);
  return found;
}

const [mode, version, base] = process.argv.slice(2);
if (!version || !(mode === "next" || mode === "own" || (mode === "declares" && base))) {
  console.error(
    "usage: node scripts/changelog.mjs next|own <version>, or declares <version> <commit>",
  );
  process.exit(1);
}
const [major, minor, patch] = version.split("-")[0].split(".").map(Number);
const prerelease = version.includes("-");
const nextMinor = `${major}.${minor + 1}.0`;
const nextMajor = `${major + 1}.0.0`;

const problems = [];
/** Refuses, and names the lines it is about. */
const refuse = (why, items = []) =>
  problems.push([why, ...items.map((it) => `  CHANGELOG.md:${it.line}: ${it.first}`)].join("\n"));

const { sections, openFence } = read(readFileSync("CHANGELOG.md", "utf8"));
const named = (name) => sections.filter((section) => section.name === name);
const unreleased = named("unreleased");
const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", "pipe", "inherit"],
  });
const tags = new Set(git("tag", "--list", "core-v*").split("\n"));

if (mode === "declares") {
  const told = (list) =>
    list
      .map(sort)
      .flatMap((it) => [...it.behavior, ...it.breaking])
      .filter((it) => it.type === "entry");
  // As text, not by its line: an entry that was moved or wrapped again is not
  // new, and one that says more than before is.
  const then = read(git("show", `${base}:CHANGELOG.md`)).sections;
  const known = new Set(told(then).map((it) => plain(it.text)));
  // A major is bumped by hand, and has its entries under its own version.
  const waiting = tags.has(`core-v${version}`) ? unreleased : [...unreleased, ...named(version)];
  for (const it of told(waiting)) {
    if (!known.has(plain(it.text))) console.log(`CHANGELOG.md:${it.line}: ${it.first}`);
  }
  process.exit(0);
}

if (openFence) refuse("this code block never ends:", [{ line: openFence, first: "```" }]);

// The release dates this heading, so it finds one, written exactly like this.
if (unreleased.length > 1 || unreleased.some((it) => !/^## \[Unreleased\]$/.test(it.first))) {
  refuse(
    "there must be one unreleased section, headed '## [Unreleased]' and nothing else",
    unreleased,
  );
}

// And nothing above it, which the release would size and never date.
const above = named("")[0].items.filter((it) => (isBlock(it) ? it.type !== "text" : it.level > 1));
if (above.length > 0) {
  refuse("this stands above every version. Put it under '## [Unreleased]'", above);
}

// A card that was in progress during a release can merge its entry under a
// version that is already out, without a conflict. Every version is looked at:
// a card can stay open over several releases. Counted, not compared: somebody
// may correct a released entry later. A release that shipped without a section
// of its own has nothing to count against.
const bullets = (list) =>
  list.flatMap((it) => it.items).filter((it) => it.type === "entry" || it.type === "other bullet");
for (const name of new Set(sections.map((section) => section.name))) {
  const tag = `core-v${name}`;
  if (!tags.has(tag)) continue;
  const then = read(git("show", `refs/tags/${tag}:CHANGELOG.md`)).sections.filter(
    (it) => it.name === name,
  );
  const shipped = bullets(then);
  const now = bullets(named(name));
  if (then.length === 0 || now.length <= shipped.length) continue;
  const known = new Set(shipped.map((it) => it.first));
  refuse(
    `'## [${name}]' has ${now.length} entries, and ${name} is out with ${shipped.length}. ` +
      `Move what ${name} did not ship with to '## [Unreleased]'. If it did ship with it, make it part of ` +
      `an entry that is there, as an indented line. Not in ${tag}:`,
    now.filter((it) => !known.has(it.first)),
  );
}

const placed =
  `Move it below '### Behavior changes' or '### Breaking changes', as an entry that starts with '- ' ` +
  `(${RULE} says which), or reword it if nothing changes for an app`;
const major_ =
  `The pull request that brings it bumps the four packages to ${nextMajor}, ` +
  `which the owner decides (${RULE}, "Releasing a version")`;

// Everything above the first version belongs to what is not released yet.
const pending = [...named(""), ...unreleased].map(sort);
const all = (sorted, key) => sorted.flatMap((it) => it[key]);
const refuseUnclear = (sorted) => {
  const unclear = all(sorted, "unclear");
  if (unclear.length === 0) return;
  refuse(
    `such a heading says that something changes, and decides no version. Put each entry under ` +
      `'### Behavior changes' or '### Breaking changes' (${RULE} says which), or under the part it is ` +
      `about, '### Server' for example, if nothing changes for an app:`,
    unclear,
  );
};

// A prerelease is never bumped by machine, so nothing depends on what follows it.
const sized = mode === "next" && !prerelease;

// What stands under a newer version ships before it: with the next release, or
// with this one while it is not out.
if (sized || mode === "own") {
  const newer = sections.filter((it) => {
    const [a, b, c] = it.name.split("-")[0].split(".").map(Number);
    return a > major || (a === major && (b > minor || (b === minor && c > patch)));
  });
  if (newer.length > 0) {
    refuse(
      `the packages are at ${version}, and the changelog has a newer version. ` +
        `Put what is not released yet under '## [${mode === "own" ? version : "Unreleased"}]'`,
      newer,
    );
  }
}

if (sized) {
  const breaking = all(pending, "breaking");
  if (breaking.length > 0) refuse(`a breaking change is a major. ${major_}:`, breaking);
  refuseUnclear(pending);
  const stray = all(pending, "stray");
  if (stray.length > 0) {
    refuse(
      `this says that something changes for apps, where it decides no version. ${placed}:`,
      stray,
    );
  }
}

if (mode === "own") {
  const waiting = unreleased.flatMap((it) => it.items).filter(isBlock);
  if (waiting.length > 0) {
    refuse(
      `${version} is not out yet, and ships as it is: move the entries under '## [Unreleased]' to ` +
        `'## [${version}]'. (If its release is running now, wait until the tag core-v${version} ` +
        `exists, and run this again. If it's on npm, this clone has no tags: ` +
        `git fetch --tags.) They are:`,
      waiting,
    );
  }
  // Together with what waits: it is about to move here.
  const own = [...pending, ...named(version).map(sort)];
  const isMajor = minor === 0 && patch === 0;
  if (!prerelease && !isMajor) {
    const breaking = all(own, "breaking");
    if (breaking.length > 0) {
      refuse(`${version} is not a major, and has a breaking change. ${major_}:`, breaking);
    }
    refuseUnclear(own);
    // A minor may change behaviour, whatever entry says so.
    const stray = all(own, "stray").filter(
      (it) => patch > 0 || SAYS_BREAKING.test(plain(it.text ?? it.rest)),
    );
    if (stray.length > 0) {
      refuse(
        `${version} is not a major, and this says that something changes for apps. ${placed}:`,
        stray,
      );
    }
    const changes = all(own, "behavior");
    if (patch > 0 && changes.length > 0) {
      refuse(
        `${version} is a patch, and changes something for apps. Bump the four packages to ` +
          `${nextMinor} by hand on dev, which the owner decides (${RULE}, "Releasing a version"):`,
        changes,
      );
    }
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem.replace(/^/gm, "auto-release: "));
  process.exit(1);
}
if (mode === "next") console.log(all(pending, "behavior").length > 0 ? "minor" : "patch");
