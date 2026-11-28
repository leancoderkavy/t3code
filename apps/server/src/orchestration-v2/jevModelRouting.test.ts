import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "@effect/vitest";

import { routeModelWithJev } from "./jevModelRouting.ts";

const now = "2026-11-28T12:00:00.000Z";
const projectId = ProjectId.make("project");
const environment = { T3CODE_JEV_ROUTING: "1", TYPESAFE_API_KEY: "test-key" };

function provider(driver: string, slug: string, usedPercent?: number): ServerProvider {
  return {
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(driver),
    displayName: "Private account label",
    checkedAt: now,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "private@example.com" },
    models: [{ slug, name: slug, isCustom: false, capabilities: null }],
    ...(usedPercent === undefined
      ? {}
      : {
          usageLimits: {
            checkedAt: now,
            windows: [{ id: "week", kind: "weekly", label: "Week", usedPercent }],
          },
        }),
    skills: [],
    slashCommands: [],
  };
}

const input = {
  task: "Fix a typo in the documentation.",
  fallback: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
  projectId,
  providers: [
    provider("claudeAgent", "claude-haiku-5-5", 25),
    provider("codex", "gpt-6.2-sol", 75),
    provider("cursor", "composer-3", 10),
    provider("antigravity", "gemini-4-neon"),
  ],
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {
      [projectId]: {
        providerInstances: {
          [ProviderInstanceId.make("cursor")]: { enabled: true },
          [ProviderInstanceId.make("antigravity")]: { enabled: true },
        },
      },
    },
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  now: Date.parse(now),
} as const satisfies Parameters<typeof routeModelWithJev>[0];

afterEach(() => vi.unstubAllGlobals());

it.effect("passes the task and quota windows for all four providers without account details", () =>
  Effect.gen(function* () {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ answers: { route: { type: "choice", choice: "model_3" } } }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(yield* routeModelWithJev(input, environment)).toEqual({
      instanceId: "cursor",
      model: "composer-3",
    });

    const [url, request] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://openrouter.ai/api/v1/systemone");
    const body = yield* Effect.promise(() => new Response(request?.body).text());
    expect(body).not.toContain("private@example.com");
    expect(body).not.toContain("Private account label");
    const payload = yield* Effect.promise(() => new Response(body).json());
    expect(payload).toMatchObject({
      state: {
        task: input.task,
        candidates: [
          {
            id: "model_1",
            provider: "Claude",
            model: "claude-haiku-5-5",
            usage: [{ window: "weekly", usedPercent: 25 }],
          },
          {
            id: "model_2",
            provider: "Codex",
            model: "gpt-6.2-sol",
            usage: [{ window: "weekly", usedPercent: 75 }],
          },
          {
            id: "model_3",
            provider: "Cursor",
            model: "composer-3",
            usage: [{ window: "weekly", pool: "week", usedPercent: 10 }],
          },
          { id: "model_4", provider: "Antigravity", model: "gemini-4-neon", usage: [] },
        ],
      },
    });
  }),
);

it.effect("filters exhausted, unauthenticated, and project-disabled instances", () =>
  Effect.gen(function* () {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ answers: { route: { type: "choice", choice: "model_1" } } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const filtered = {
      ...input,
      providers: [
        provider("claudeAgent", "claude-haiku-5-5", 100),
        input.providers[1],
        { ...input.providers[2], auth: { status: "unauthenticated" as const } },
        input.providers[3],
      ],
      settings: DEFAULT_SERVER_SETTINGS,
    };
    expect(yield* routeModelWithJev(filtered, environment)).toEqual(input.fallback);
    const payload = yield* Effect.promise(() =>
      new Response(fetcher.mock.calls[0]?.[1]?.body).json(),
    );
    expect(payload).toMatchObject({ state: { candidates: [expect.anything()] } });
  }),
);

it.effect("preserves the fallback if Jev chooses an unknown model or routing is disabled", () =>
  Effect.gen(function* () {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ answers: { route: { type: "choice", choice: "unknown" } } }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(yield* routeModelWithJev(input, environment)).toBe(input.fallback);
    expect(yield* routeModelWithJev(input, {})).toBe(input.fallback);
    expect(fetcher).toHaveBeenCalledTimes(1);
  }),
);
