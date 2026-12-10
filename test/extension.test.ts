/**
 * Extension entry point: the factory awaits the install before registering its
 * handlers, so session_start cannot race it (pi awaits a factory that returns a
 * promise). These tests drive the factory with a fake ExtensionAPI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extensionFactory from "../extensions/index.ts";
import { loadHost, piVersion } from "../src/host.ts";
import { uninstallPiTrueCopy } from "../src/install.ts";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

function fakeApi(): { api: ExtensionAPI; handlers: Map<string, Handler[]> } {
  const handlers = new Map<string, Handler[]>();
  const api = {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
  };
  return { api: api as unknown as ExtensionAPI, handlers };
}

function fakeCtx(): { ctx: unknown; notices: Array<[string, string]> } {
  const notices: Array<[string, string]> = [];
  const ctx = {
    ui: {
      notify(message: string, level: string) {
        notices.push([message, level]);
      },
    },
  };
  return { ctx, notices };
}

async function fire(handlers: Map<string, Handler[]>, name: string, ctx: unknown, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    for (const handler of handlers.get(name) ?? []) await handler({}, ctx);
  }
}

test("extension: the factory awaits the install, so session_start does not warn", async () => {
  await uninstallPiTrueCopy();
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const { ctx, notices } = fakeCtx();
    await fire(handlers, "session_start", ctx);
    assert.deepEqual(notices, [], "a successful install must not warn");
    await fire(handlers, "session_shutdown", ctx);
  } finally {
    uninstallPiTrueCopy();
  }
});

test("extension: a failed install warns once, at session_start", async () => {
  await uninstallPiTrueCopy();
  const host = await loadHost();
  const proto = host.classes.Editor.prototype;
  const original = proto.layoutText;
  // Simulate a pi release whose target shape changed: verifyTargets fails.
  proto.layoutText = function (_a: unknown, _b: unknown) {};
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const { ctx, notices } = fakeCtx();
    await fire(handlers, "session_start", ctx, 2);
    assert.deepEqual(notices, [[`pi-true-copy: pi ${piVersion(host)} not supported, copy unchanged`, "warning"]]);
  } finally {
    proto.layoutText = original;
    uninstallPiTrueCopy();
  }
});
