// The settings of a server (`settings.ts`). Most of these came from the
// quickdraw template with the functions they are about, and so did every
// sentence.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { originAllowlist } from "../auth/routes/origins";
import {
  addressProblems,
  allowedOriginsFromEnv,
  apiUrl,
  apiUrlProblem,
  defaultAccessProblem,
  defaultServiceAccess,
  devAuthFlagProblems,
  encryptionKeyProblem,
  isDevelopmentEnv,
  jwtSecretFromEnv,
  jwtSecretProblem,
  missingProblem,
  portFromEnv,
  portProblem,
  settingsProblems,
  trustProxyFromEnv,
  versionFromEnv,
} from "./settings";

const CODESPACE = "https://someone-else-3000.app.github.dev";

/** The variables these tests decide by, unset unless a test sets them. */
const VARIABLES = [
  "API_URL",
  "CLIENT_URL",
  "EXTRA_ALLOWED_ORIGINS",
  "BACKEND_PORT",
  "PORT",
  "TRUST_PROXY",
  "JWT_SECRET",
];

/** Every setting that production needs. */
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://boot:boot@127.0.0.1:1/boot",
  JWT_SECRET: "a-boot-test-secret-of-at-least-32-characters",
  CLIENT_URL: "https://app.example.com",
  API_URL: "https://api.example.com",
  ENCRYPTION_KEY: "0".repeat(64),
};

beforeEach(() => {
  for (const name of VARIABLES) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("allowedOriginsFromEnv", () => {
  const isAllowed = (origin: string, env?: NodeJS.ProcessEnv): boolean =>
    originAllowlist(allowedOriginsFromEnv(env), "test").allowed(origin) !== null;

  it("in production: CLIENT_URL and EXTRA_ALLOWED_ORIGINS, never a Codespace or localhost", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CLIENT_URL", "https://app.example.com");
    vi.stubEnv("EXTRA_ALLOWED_ORIGINS", "https://staging.example.com");

    expect(isAllowed("https://app.example.com")).toBe(true);
    expect(isAllowed("https://staging.example.com")).toBe(true);
    // anyone can open a Codespace: in production it would be a sign-in
    // return, a CORS origin and a cookie origin for any GitHub user
    expect(isAllowed(CODESPACE)).toBe(false);
    expect(isAllowed("http://localhost:3000")).toBe(false);
    expect(isAllowed("https://evil.example.com")).toBe(false);
  });

  it("with NODE_ENV unset or staging: no localhost either (production's list)", () => {
    vi.stubEnv("CLIENT_URL", "https://app.example.com");
    for (const nodeEnv of [undefined, "staging"]) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      expect(isAllowed("https://app.example.com")).toBe(true);
      expect(isAllowed("http://localhost:3000")).toBe(false);
    }
  });

  it("under NODE_ENV development or test: localhost too, and no Codespace", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CLIENT_URL", "http://localhost:3000");

    expect(isAllowed("http://localhost:3000")).toBe(true);
    expect(isAllowed("http://localhost:3105")).toBe(true);
    // anyone can open a Codespace, in development too
    expect(isAllowed(CODESPACE)).toBe(false);
    expect(isAllowed("https://evil.example.com")).toBe(false);
    // the pattern is anchored
    expect(isAllowed("http://localhost:3000.evil.example.com")).toBe(false);
  });

  it("in a Codespace: its own web app (CLIENT_URL), no other", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CLIENT_URL", "https://mine-3000.app.github.dev");

    expect(isAllowed("https://mine-3000.app.github.dev")).toBe(true);
    expect(isAllowed(CODESPACE)).toBe(false);
  });

  it("begins with the web app, whose path doesn't count, and takes an empty setting for none", () => {
    expect(allowedOriginsFromEnv({ CLIENT_URL: "https://app.example.com/start?x=1" })).toEqual([
      "https://app.example.com",
    ]);
    expect(allowedOriginsFromEnv({ CLIENT_URL: "", EXTRA_ALLOWED_ORIGINS: " , " })).toEqual([
      "http://localhost:3000",
    ]);
  });
});

describe("addressProblems", () => {
  it("names each address that is none", () => {
    expect(
      addressProblems({
        CLIENT_URL: "app.example.com",
        EXTRA_ALLOWED_ORIGINS: "https://staging.example.com,*,ftp://files.example.com",
        API_URL: "localhost:4000",
      }),
    ).toEqual([
      'CLIENT_URL must be a web address such as https://app.example.com, not "app.example.com"',
      'EXTRA_ALLOWED_ORIGINS must list a web address such as https://app.example.com, not "*"',
      'EXTRA_ALLOWED_ORIGINS must list a web address such as https://app.example.com, not "ftp://files.example.com"',
      'API_URL must be a web address such as https://app.example.com, not "localhost:4000"',
    ]);
    expect(addressProblems({})).toEqual([]);
    expect(addressProblems(PRODUCTION)).toEqual([]);
  });
});

describe("encryptionKeyProblem", () => {
  it("takes 64 hex characters, or no key", () => {
    expect(encryptionKeyProblem("0123456789abcdef".repeat(4))).toBeNull();
    expect(encryptionKeyProblem("0123456789ABCDEF".repeat(4))).toBeNull();
    expect(encryptionKeyProblem(undefined)).toBeNull();
    expect(encryptionKeyProblem("")).toBeNull();
  });

  it("names a key that would fail every sign-in's encryption", () => {
    expect(encryptionKeyProblem("not-hex")).toMatch(/64 hex characters/);
    // 64 characters, not all hex: Buffer.from would cut it short
    expect(encryptionKeyProblem(`${"0".repeat(63)}g`)).toMatch(/64 hex characters/);
    expect(encryptionKeyProblem("0".repeat(62))).toMatch(/64 hex characters/);
  });
});

describe("apiUrl and apiUrlProblem", () => {
  it("falls back to localhost while every web origin is on this machine", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BACKEND_PORT", "4010");
    expect(apiUrlProblem()).toBeNull();
    expect(apiUrl()).toBe("http://localhost:4010");

    vi.stubEnv("CLIENT_URL", "http://localhost:3000");
    vi.stubEnv(
      "EXTRA_ALLOWED_ORIGINS",
      "http://127.0.0.1:3001, http://app.localhost:3002, http://[::1]:3003",
    );
    expect(apiUrlProblem()).toBeNull();
    expect(apiUrl()).toBe("http://localhost:4010");
  });

  it("refuses the fallback for a web app on another machine, in every NODE_ENV", () => {
    vi.stubEnv("CLIENT_URL", "https://dev.example.com");
    vi.stubEnv("PORT", "5016");
    for (const nodeEnv of ["development", "test", "production"]) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      expect(apiUrlProblem()).toBe(
        "API_URL is required: CLIENT_URL is https://dev.example.com, not this machine, " +
          "so sign-in redirects would point at http://localhost:5016. Set API_URL to the API's public URL",
      );
      expect(() => apiUrl()).toThrow(/API_URL is required/);
    }

    // a phone on the LAN cannot reach this machine's localhost either
    vi.stubEnv("CLIENT_URL", "http://192.168.80.183:3000");
    expect(apiUrlProblem()).toMatch(
      /CLIENT_URL is http:\/\/192\.168\.80\.183:3000, not this machine/,
    );
  });

  it("refuses it for an EXTRA_ALLOWED_ORIGINS entry on another machine", () => {
    vi.stubEnv("CLIENT_URL", "http://localhost:3000");
    vi.stubEnv("EXTRA_ALLOWED_ORIGINS", "http://localhost:3001,https://staging.example.com/");
    expect(apiUrlProblem()).toBe(
      "API_URL is required: EXTRA_ALLOWED_ORIGINS lists https://staging.example.com, not this " +
        "machine, so sign-in redirects would point at http://localhost:4000. Set API_URL to the API's public URL",
    );
  });

  it("takes API_URL whatever the web origins, and an empty one as unset", () => {
    vi.stubEnv("CLIENT_URL", "https://dev.example.com");
    vi.stubEnv("API_URL", "https://dev-api.example.com");
    expect(apiUrlProblem()).toBeNull();
    expect(apiUrl()).toBe("https://dev-api.example.com");

    vi.stubEnv("API_URL", "");
    expect(apiUrlProblem()).toMatch(/^API_URL is required/);
  });
});

describe("the port", () => {
  it("is BACKEND_PORT, else PORT, else 4000, and an empty one counts as unset", () => {
    expect(portFromEnv({ BACKEND_PORT: "4010", PORT: "8080" })).toBe(4010);
    expect(portFromEnv({ BACKEND_PORT: "", PORT: "8080" })).toBe(8080);
    expect(portFromEnv({ PORT: "0" })).toBe(0);
    expect(portFromEnv({})).toBe(4000);
    expect(portProblem({})).toBeNull();
  });

  it("is named when it's no number that a port can have", () => {
    expect(portProblem({ PORT: "http" })).toBe('PORT must be a number from 0 to 65535, not "http"');
    expect(portProblem({ BACKEND_PORT: "70000", PORT: "80" })).toBe(
      'BACKEND_PORT must be a number from 0 to 65535, not "70000"',
    );
  });
});

describe("trustProxyFromEnv", () => {
  it("trusts one proxy in production, as before", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("API_URL", "https://api.example.com");
    expect(trustProxyFromEnv()).toEqual({ value: 1, source: "production" });
  });

  it("trusts none locally", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(trustProxyFromEnv()).toEqual({ value: false, source: "default" });
    vi.stubEnv("API_URL", "http://localhost:4000");
    expect(trustProxyFromEnv()).toEqual({ value: false, source: "default" });
  });

  it("infers one proxy for a hosted instance outside production: an https API_URL", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("API_URL", "https://dev-api.example.com");
    expect(trustProxyFromEnv()).toEqual({ value: 1, source: "API_URL" });
  });

  it("takes TRUST_PROXY over every default: a number of hops, or false", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TRUST_PROXY", "2");
    expect(trustProxyFromEnv()).toEqual({ value: 2, source: "TRUST_PROXY" });
    vi.stubEnv("TRUST_PROXY", "false");
    expect(trustProxyFromEnv()).toEqual({ value: false, source: "TRUST_PROXY" });

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("API_URL", "https://dev-api.example.com");
    vi.stubEnv("TRUST_PROXY", "0");
    expect(trustProxyFromEnv()).toEqual({ value: 0, source: "TRUST_PROXY" });
    vi.stubEnv("TRUST_PROXY", " FALSE ");
    expect(trustProxyFromEnv()).toEqual({ value: false, source: "TRUST_PROXY" });
  });

  it("names a TRUST_PROXY it cannot read, true included: every hop would let a client name its address", () => {
    for (const value of ["true", " TRUE ", "yes", "loopback", "-1", "1.5", "10.0.0.0/8"]) {
      vi.stubEnv("TRUST_PROXY", value);
      expect(trustProxyFromEnv()).toEqual({
        problem: `TRUST_PROXY must be a number of proxy hops (1 behind one proxy, 0 or false for none), not "${value.trim()}"`,
      });
    }
  });
});

describe("isDevelopmentEnv", () => {
  it("is NODE_ENV development or test, and nothing else (unset included)", () => {
    expect(isDevelopmentEnv({ NODE_ENV: "development" })).toBe(true);
    expect(isDevelopmentEnv({ NODE_ENV: "test" })).toBe(true);
    expect(isDevelopmentEnv({})).toBe(false);
    for (const NODE_ENV of ["", "production", "staging", "Development"]) {
      expect(isDevelopmentEnv({ NODE_ENV })).toBe(false);
    }
  });
});

describe("jwtSecretFromEnv", () => {
  it("takes JWT_SECRET in every NODE_ENV", () => {
    vi.stubEnv("NODE_ENV", "staging");
    vi.stubEnv("JWT_SECRET", "a-secret-of-at-least-32-characters-long");
    expect(jwtSecretFromEnv()).toBe("a-secret-of-at-least-32-characters-long");
  });

  it("stands in a development secret under development or test only", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(jwtSecretFromEnv()).toMatch(/DO-NOT-USE-IN-PRODUCTION/u);
    for (const nodeEnv of [undefined, "staging", "production"]) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      expect(() => jwtSecretFromEnv()).toThrow(/JWT_SECRET environment variable is required/u);
    }
  });
});

describe("devAuthFlagProblems", () => {
  it("lets the development sign-ins run under NODE_ENV development or test", () => {
    for (const NODE_ENV of ["development", "test"]) {
      expect(
        devAuthFlagProblems({
          NODE_ENV,
          ENABLE_MOCK_OAUTH: "true",
          ENABLE_DEV_CREDENTIALS: "true",
        }),
      ).toEqual([]);
    }
  });

  it("names each development sign-in turned on under any other NODE_ENV, unset included", () => {
    expect(
      devAuthFlagProblems({
        NODE_ENV: "production",
        ENABLE_DEV_CREDENTIALS: "true",
        ENABLE_MOCK_OAUTH: "true",
      }),
    ).toEqual([
      "ENABLE_DEV_CREDENTIALS=true is not allowed in production",
      "ENABLE_MOCK_OAUTH=true is not allowed in production",
    ]);
    expect(devAuthFlagProblems({ NODE_ENV: "staging", ENABLE_MOCK_OAUTH: "true" })).toEqual([
      "ENABLE_MOCK_OAUTH=true needs NODE_ENV=development (NODE_ENV is staging)",
    ]);
    expect(devAuthFlagProblems({ ENABLE_MOCK_OAUTH: "true" })).toEqual([
      "ENABLE_MOCK_OAUTH=true needs NODE_ENV=development (NODE_ENV is unset)",
    ]);
  });

  it("asks nothing of flags left off", () => {
    expect(devAuthFlagProblems({ NODE_ENV: "production" })).toEqual([]);
    expect(devAuthFlagProblems({ NODE_ENV: "production", ENABLE_MOCK_OAUTH: "false" })).toEqual([]);
  });
});

describe("defaultServiceAccess and defaultAccessProblem", () => {
  it("reads each service's level, and passes over what is none", () => {
    expect(
      defaultServiceAccess({
        SERVICE_DEFAULT_ACCESS: "userService:Read, chatService:Moderate,:Read,docService:read,x",
      }),
    ).toEqual({ userService: "Read", chatService: "Moderate" });
    expect(defaultServiceAccess({})).toEqual({});
  });

  it("takes Public and Read defaults, or none, in every NODE_ENV", () => {
    for (const NODE_ENV of [undefined, "staging", "production", "development"]) {
      expect(defaultAccessProblem({ NODE_ENV })).toBeNull();
      expect(defaultAccessProblem({ NODE_ENV, SERVICE_DEFAULT_ACCESS: "" })).toBeNull();
      expect(
        defaultAccessProblem({
          NODE_ENV,
          SERVICE_DEFAULT_ACCESS: "userService:Read, chatService:Public",
        }),
      ).toBeNull();
    }
  });

  it("names every default above Read outside development and test, unset included", () => {
    for (const NODE_ENV of [undefined, "staging", "production"]) {
      expect(
        defaultAccessProblem({
          NODE_ENV,
          SERVICE_DEFAULT_ACCESS: "userService:Read, chatService:Moderate, docService:Admin",
        }),
      ).toBe(
        "SERVICE_DEFAULT_ACCESS gives every signed-in user chatService:Moderate, docService:Admin: " +
          "outside development and test the highest default is Read",
      );
    }
  });

  it("lets development and test give any default", () => {
    for (const NODE_ENV of ["development", "test"]) {
      expect(
        defaultAccessProblem({ NODE_ENV, SERVICE_DEFAULT_ACCESS: "userService:Admin" }),
      ).toBeNull();
    }
  });
});

describe("missingProblem", () => {
  it("asks for production's settings anywhere but in development and in tests", () => {
    for (const NODE_ENV of [undefined, "staging", "production"]) {
      expect(
        missingProblem({ NODE_ENV, API_URL: "https://api.example.com", JWT_SECRET: " " }),
      ).toBe(
        "Missing required environment variables: DATABASE_URL, JWT_SECRET, CLIENT_URL, ENCRYPTION_KEY",
      );
    }
    expect(missingProblem(PRODUCTION)).toBeNull();
    expect(missingProblem({ NODE_ENV: "test" })).toBeNull();
  });
});

describe("jwtSecretProblem", () => {
  it("refuses a secret that is easily guessed, wherever it's set", () => {
    expect(jwtSecretProblem({ JWT_SECRET: "x".repeat(31), NODE_ENV: "development" })).toBe(
      "JWT_SECRET must have at least 32 characters (openssl rand -hex 32)",
    );
    expect(jwtSecretProblem({ JWT_SECRET: "x".repeat(32) })).toBeNull();
    // Whether it may be missing is another question
    expect(jwtSecretProblem({ JWT_SECRET: "" })).toBeNull();
    expect(jwtSecretProblem({})).toBeNull();
  });
});

describe("versionFromEnv", () => {
  it("has the deploy's word before the app's", () => {
    expect(versionFromEnv("1.2.3", { BUILD_VERSION: "f00ba4" })).toBe("f00ba4");
    expect(versionFromEnv("1.2.3", { BUILD_VERSION: "" })).toBe("1.2.3");
    expect(versionFromEnv(undefined, {})).toBeUndefined();
  });
});

describe("settingsProblems", () => {
  it("has nothing to say about settings that are right", () => {
    expect(settingsProblems(PRODUCTION)).toEqual([]);
    expect(settingsProblems({ NODE_ENV: "development" })).toEqual([]);
  });

  it("says everything at once, and nothing twice", () => {
    expect(
      settingsProblems({
        CLIENT_URL: "https://app.example.com",
        ENABLE_MOCK_OAUTH: "true",
        SERVICE_DEFAULT_ACCESS: "userService:Admin",
        ENCRYPTION_KEY: "short",
        TRUST_PROXY: "true",
        PORT: "http",
      }),
    ).toEqual([
      "Missing required environment variables: DATABASE_URL, JWT_SECRET, API_URL",
      "ENABLE_MOCK_OAUTH=true needs NODE_ENV=development (NODE_ENV is unset)",
      "SERVICE_DEFAULT_ACCESS gives every signed-in user userService:Admin: outside development and test the highest default is Read",
      "ENCRYPTION_KEY must be 64 hex characters (32 bytes: openssl rand -hex 32)",
      'TRUST_PROXY must be a number of proxy hops (1 behind one proxy, 0 or false for none), not "true"',
      'PORT must be a number from 0 to 65535, not "http"',
    ]);
  });

  it("asks for API_URL in development, too, when the web app is on another machine", () => {
    expect(
      settingsProblems({ NODE_ENV: "development", CLIENT_URL: "https://dev.example.com" }),
    ).toEqual([expect.stringMatching(/^API_URL is required: CLIENT_URL is https:\/\/dev/)]);
  });
});
