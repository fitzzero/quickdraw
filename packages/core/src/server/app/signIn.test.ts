// What quickdraw makes of the few words an app has for its sign-in: which
// ways are offered, in which order, and what is wrong with their settings.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger } from "../__tests__/fixtures";
import { createMemorySessionStore, guest } from "../auth";
import { openSignIn, signInProblems, type SignIn } from "./signIn";

const KEYS = ["GOOGLE", "DISCORD", "GITHUB"].flatMap((name) => [
  `${name}_CLIENT_ID`,
  `${name}_CLIENT_SECRET`,
]);

beforeEach(() => {
  for (const name of [...KEYS, "API_URL", "BACKEND_PORT", "PORT", "ENABLE_MOCK_OAUTH"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("CLIENT_URL", "http://localhost:3000");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function open(more: Partial<SignIn>) {
  const signIn: SignIn = {
    with: ["demo"],
    sessions: createMemorySessionStore(),
    onLogin: () => "ada",
    grants: () => ({}),
    demoUsers: () => Promise.resolve([]),
    ...more,
  };
  return openSignIn(signIn, {
    allowedOrigins: ["http://localhost:3000"],
    onRevoke: () => undefined,
    logger: captureLogger(),
  });
}

describe("the ways to sign in", () => {
  it("are offered in the app's order, those with their keys, and the demo in development", () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "id");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_CLIENT_ID", "id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
    const ways = [
      "github",
      "demo",
      "discord",
      guest({ createUser: () => ({ userId: "g1" }) }),
      "google",
    ] as const;
    const offered = (): string[] =>
      open({ with: ways })
        .routes.providers()
        .map(({ id }) => id);
    expect(offered()).toEqual(["github", "guest", "google"]);
    vi.stubEnv("ENABLE_MOCK_OAUTH", "true");
    expect(offered()).toEqual(["github", "mock", "guest", "google"]);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "a-secret-of-at-least-32-characters-");
    expect(offered()).toEqual(["github", "guest", "google"]);
  });

  it("are refused by name when quickdraw knows none of that name, or the demo has nobody", () => {
    expect(() => open({ with: ["gogle" as never] })).toThrow(
      'defineApp: signIn.with has "gogle", and quickdraw knows "google", "discord", "github" and "demo"',
    );
    expect(() => open({ demoUsers: undefined })).toThrow(
      'defineApp: signIn.with has "demo", which shows demoUsers, and has none',
    );
  });
});

describe("signInProblems", () => {
  it("wants both keys or neither", () => {
    const ways = { with: ["google", "discord", "demo"] } as const;
    expect(signInProblems(ways, { NODE_ENV: "development" })).toEqual([]);
    expect(signInProblems(ways, { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" })).toEqual([]);
    expect(signInProblems(ways, { GOOGLE_CLIENT_ID: "id", DISCORD_CLIENT_SECRET: "s" })).toEqual([
      "GOOGLE_CLIENT_SECRET is missing: GOOGLE_CLIENT_ID is set",
      "DISCORD_CLIENT_ID is missing: DISCORD_CLIENT_SECRET is set",
    ]);
    // Somebody else's setting, as far as this app goes
    expect(
      signInProblems({ with: ["demo"] }, { NODE_ENV: "development", GOOGLE_CLIENT_ID: "id" }),
    ).toEqual([]);
  });

  it("wants one that has its keys when there's no other way", () => {
    expect(signInProblems({ with: ["google", "github"] }, {})).toEqual([
      "Nobody could sign in: it takes GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET",
    ]);
    expect(
      signInProblems(
        { with: ["google", "github"] },
        { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "s" },
      ),
    ).toEqual([]);
  });

  it.each(["production", "staging", undefined])(
    "counts no demo as a way under NODE_ENV=%s",
    (NODE_ENV) => {
      const env = { NODE_ENV };
      const keys = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" };
      expect(signInProblems({ with: ["google", "demo"] }, env)).toEqual([
        "Nobody could sign in: it takes GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
      ]);
      expect(signInProblems({ with: ["google", "demo"] }, { ...env, ...keys })).toEqual([]);
      expect(signInProblems({ with: ["demo"] }, env)).toEqual([
        'Nobody could sign in: "demo" is only there in development and in tests',
      ]);
      const own = guest({ createUser: () => ({ userId: "g1" }) });
      expect(signInProblems({ with: ["google", "demo", own] }, env)).toEqual([]);
    },
  );

  it.each(["development", "test"])(
    "needs no keys beside the demo under NODE_ENV=%s",
    (NODE_ENV) => {
      expect(signInProblems({ with: ["google", "demo"] }, { NODE_ENV })).toEqual([]);
      expect(signInProblems({ with: ["demo"] }, { NODE_ENV })).toEqual([]);
    },
  );
});
