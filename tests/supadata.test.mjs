import test from "node:test";
import assert from "node:assert/strict";
import { requestCaptionTrack } from "../extension/engine/caption-requests.js";
import { captions } from "../extension/engine/providers.js";
import { readCaptionKeys } from "../extension/lib/caption-keys.js";

const testKeys = [{ id: "a", value: "test-a" }, { id: "b", value: "test-b" }];
const video = "vl7HiMdGfjo";
const track = () => Response.json({ lang: "en", content: [{ offset: 0, duration: 1200, text: "Start here." }] });
const monthly = () => Response.json({ error: "limit-exceeded", details: "Plan usage limit was exceeded." }, { status: 429 });

test("Supadata identifies a spent monthly allowance from the documented 429 body", async (context) => {
  context.mock.method(globalThis, "fetch", async () => monthly());
  await assert.rejects(captions("test-key", video), { code: "supadata-monthly-quota" });
});

test("other Supadata 429 responses carry a retry time and do not report a spent allowance", async (context) => {
  const now = 1800000000000;
  context.mock.method(Date, "now", () => now);
  const responses = [
    Response.json({ error: "limit-exceeded", details: "Global request rate limit was exceeded." }, {
      status: 429, headers: { "Retry-After": "3" }
    }),
    new Response("Unrecognized 429", { status: 429 })
  ];
  context.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(captions("test-key", video), {
    code: "supadata-rate-limited", retryAt: now + 3000
  });
  await assert.rejects(captions("test-key", video), { code: "supadata-rate-limited" });
});

test("a Supadata 402 response reports an unavailable plan feature", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 402 }));
  await assert.rejects(captions("test-key", video), /套餐.*功能/u);
});

test("retains a legacy credential and ignores duplicate saved keys", () => {
  assert.deepEqual(readCaptionKeys({ captionKey: " old-key " }), [{ id: "legacy", value: "old-key" }]);
  assert.deepEqual(readCaptionKeys({ captionKeys: [...testKeys, { id: "c", value: "test-a" }] }), testKeys);
});

test("switches after confirmed exhaustion and uses the new key on the next video", async (context) => {
  const used = [];
  context.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    const key = headers["x-api-key"];
    used.push(key);
    return key === "test-a" ? monthly() : track();
  });
  let state;
  const saveState = async (value) => { state = structuredClone(value); };
  const first = await requestCaptionTrack(testKeys, video, "en", { state, saveState });
  assert.equal(first.result.cues[0].text, "Start here.");
  assert.equal(state.activeKeyId, "b");
  await requestCaptionTrack(testKeys, "jNQXAC9IVRw", "en", { state, saveState });
  assert.deepEqual(used, ["test-a", "test-b", "test-b"]);
});

test("waits and repeats a short limited request with the same key", async (context) => {
  const used = [];
  context.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    used.push({ key: headers["x-api-key"], at: Date.now() });
    if (used.length > 1) return track();
    return Response.json({ error: "limit-exceeded", details: "Request rate limit on current plan was exceeded." }, {
      status: 429, headers: { "Retry-After": "1" }
    });
  });
  await requestCaptionTrack(testKeys, video, "en", { saveState: async () => {} });
  assert.deepEqual(used.map(({ key }) => key), ["test-a", "test-a"]);
  assert.ok(used[1].at - used[0].at >= 975);
});

test("remembers a long lockout without sending an early retry or advancing to a backup", async (context) => {
  const used = [];
  context.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    used.push(headers["x-api-key"]);
    return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  });
  let state;
  const saveState = async (value) => { state = structuredClone(value); };
  await assert.rejects(requestCaptionTrack(testKeys, video, "en", { state, saveState }), /暂时限速/u);
  await assert.rejects(requestCaptionTrack(testKeys, video, "en", { state, saveState }), /暂时限速/u);
  assert.deepEqual(used, ["test-a"]);
});

test("a pending job stays with its originating key while later videos use the active key", async (context) => {
  const used = [];
  context.mock.method(globalThis, "fetch", async (url, { headers }) => {
    used.push([url.pathname, headers["x-api-key"]]);
    return track();
  });
  const state = { activeKeyId: "b" };
  const writes = [];
  const fetched = await requestCaptionTrack(testKeys, video, "en", {
    job: { id: "earlier-job", keyId: "a" }, state,
    saveState: async (value) => { writes.push(value); }
  });
  assert.equal(fetched.keyId, "a");
  assert.deepEqual(used, [["/v1/transcript/earlier-job", "test-a"]]);
  assert.deepEqual(writes, []);
});

test("stops after each saved key confirms its quota is spent", async (context) => {
  const used = [];
  context.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    used.push(headers["x-api-key"]);
    return monthly();
  });
  await assert.rejects(requestCaptionTrack(testKeys, video, "en", { saveState: async () => {} }), /月额度均已用完/u);
  assert.deepEqual(used, ["test-a", "test-b"]);
});
