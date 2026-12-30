// The words of zod after which there's a value, and no schema. In a page a stand-in takes the place of every schema
// (`notHere.ts`), and a build takes the schemas out (`../../bundler/cut.ts`): both have to know when somebody asks one.
// `notHere.test.ts` goes through every word of the installed zod, and fails for one that nobody has decided about.

/**
 * Whoever calls one of these on zod or on a schema wants an answer that only a schema has. `meta()` is without a value.
 * `get` and `has` are what a registry of schemas is asked: no schema has a member with such a name.
 */
const CALLED =
  /^(?:_?(?:safe)?(?:[Pp]arse|[Vv]alidate|[Ee]ncode|[Dd]ecode).*|spa|get|has(?:OwnProperty)?|is[A-Z].*|(?:strictI|i)mplement(?:Async)?|meta\(\)|toJSONSchema|(?:prettify|treeify|flatten|format)Error|getErrorMap|getParsedType|quotelessJson|datetimeRegex|makeIssue)$/u;
/** Whoever reads one of these of a schema, too. */
const READ =
  /^(?:_?def|_zod|_cached|type|description|format|(?:min|max)(?:Length|Value|Date)|is[A-Z].*|discriminator|options(?:Map)?|items|[Vv]alues?|[Ee]num)$/u;
/** And these of zod itself. */
const READ_OF_ZOD = /^(?:regexes|util|objectUtil)$/u;

/** Whether calling `word`, of zod or of a schema, gives an answer. */
export const isAsked = (word: string): boolean => CALLED.test(word);
/** Whether reading `word` already tells something: of a schema, or of zod itself. */
export const tells = (word: string, of: "schema" | "zod"): boolean =>
  (of === "zod" ? READ_OF_ZOD : READ).test(word);
