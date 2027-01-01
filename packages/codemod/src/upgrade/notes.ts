/* oxlint-disable import/max-dependencies -- the one list of every note */
// The upgrade notes: what a release changed that an app may have to follow.
// `quickdraw-codemod upgrade` prints the ones that touch the app, or does them
// itself. Writing one is part of making the change: add it here, and end the
// change's entry in CHANGELOG.md with `(note: <id>)`, which is the only place
// that says what version it came with (versions.ts). A test fails on an entry under
// `### Behavior changes` that names none (test/notes.test.ts). docs/releasing.md says
// how to write one.

import type { UpgradeApp } from "./app";
import { adminEditable } from "./notes/admin-editable";
import { adminServicesFields } from "./notes/admin-services-fields";
import { callRecordStages } from "./notes/call-record-stages";
import { channelRequires } from "./notes/channel-requires";
import { codespacesOrigin } from "./notes/codespaces-origin";
import { connectionRecovery } from "./notes/connection-recovery";
import { devSignInEnv } from "./notes/dev-sign-in-env";
import { hookReturnsQuery } from "./notes/hook-returns-query";
import { kitShareAll } from "./notes/kit-share-all";
import { liveResultFields } from "./notes/live-result-fields";
import { loaderReadsPrimary } from "./notes/loader-reads-primary";
import { mcpOrigins } from "./notes/mcp-origins";
import { mcpTextAnswers } from "./notes/mcp-text-answers";
import { mockSession } from "./notes/mock-session";
import { mockSignInPath } from "./notes/mock-sign-in-path";
import { ownMcpRoute } from "./notes/own-mcp-route";
import { pageAsksAKit } from "./notes/page-asks-a-kit";
import { pageLiveData } from "./notes/page-live-data";
import { queryHoldingSetData } from "./notes/query-holding-set-data";
import { redisKeyPrefix } from "./notes/redis-key-prefix";
import { resolverReads } from "./notes/resolver-reads";
import { returnToPage } from "./notes/return-to-page";
import { rowlessMethods } from "./notes/rowless-methods";
import { selfListPolicy } from "./notes/self-list-policy";
import { sessionEndedScreen } from "./notes/session-ended-screen";
import { socketRetries } from "./notes/socket-retries";
import { trackedType } from "./notes/tracked-type";
import { webSizeBudgets } from "./notes/web-size-budgets";

/** One place in the app. */
export interface Finding {
  /** From the app's root, with forward slashes. */
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  /** What stands there, in a few words. A detector that can't be sure says so here. */
  readonly detail?: string;
  /**
   * Whether it's only a guess that this call makes quickdraw's server: another package's
   * function, and options that the code doesn't show. One note asks for all of them (edits.ts).
   */
  readonly isGuess?: boolean;
}

/** A change that an app may have to follow. */
export interface UpgradeNote {
  /** Stable. The changelog entry ends with "(note: <id>)". */
  readonly id: string;
  readonly title: string;
  /** What to do, in one or two sentences, for a person or an agent. */
  readonly todo: string;
  /** Where the app is touched. Empty when it isn't. */
  detect(app: UpgradeApp): readonly Finding[];
  /**
   * The edit, when it can't change who may do what. Without it the note is done
   * by hand. It edits `app.sources`, and the command saves and formats them. What
   * `detect` still finds afterwards is left by hand.
   */
  fix?(app: UpgradeApp, findings: readonly Finding[]): void;
}

/** Of the notes that came with one version, the first ones are printed first. */
export const NOTES: readonly UpgradeNote[] = [
  // What stops the server from starting
  rowlessMethods,
  connectionRecovery,
  kitShareAll,
  devSignInEnv,
  socketRetries,
  // What warns, breaks a check or behaves in another way
  resolverReads,
  codespacesOrigin,
  sessionEndedScreen,
  selfListPolicy,
  channelRequires,
  loaderReadsPrimary,
  redisKeyPrefix,
  mcpOrigins,
  trackedType,
  ownMcpRoute,
  mcpTextAnswers,
  mockSession,
  mockSignInPath,
  returnToPage,
  pageAsksAKit,
  adminEditable,
  webSizeBudgets,
  callRecordStages,
  liveResultFields,
  pageLiveData,
  queryHoldingSetData,
  adminServicesFields,
  hookReturnsQuery,
];
