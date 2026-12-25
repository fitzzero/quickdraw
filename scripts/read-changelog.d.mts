// The types of read-changelog.mjs, for the build and the tests of packages/codemod.

/** A heading below a version, or a block: an entry or a paragraph with all its lines. */
export interface ChangelogItem {
  readonly type: "heading" | "entry" | "other bullet" | "text";
  /** 1-based. */
  readonly line: number;
  /** A heading's level. */
  readonly level?: number;
  /** The first line as it is written. */
  readonly first: string;
  /** A heading's text without marks; a block's lines, each with a space before it. */
  readonly text: string;
}

export interface ChangelogSection {
  /** The version, "unreleased", or "" for what stands above the first version. */
  readonly name: string;
  readonly line: number;
  readonly first: string;
  readonly rest: string;
  readonly items: readonly ChangelogItem[];
}

export function plain(text: string): string;

export function read(text: string): {
  readonly sections: readonly ChangelogSection[];
  /** The line of a code block that never ends. */
  readonly openFence: number | undefined;
};
