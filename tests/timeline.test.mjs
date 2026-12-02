import test from "node:test";
import assert from "node:assert/strict";
import { bufferTarget, buildTrack, clock, playingCue, refillBatch, refreshCueLayout, watchId } from "../extension/lib/timeline.js";
import { alignTranslations, captions } from "../extension/engine/providers.js";
import { subtitleFile } from "../extension/lib/export.js";

const track = buildTrack({
  lang: "EN",
  content: [
    { offset: 8000, duration: 2000, text: "Go back if you need to." },
    { offset: 1500, duration: 2500, text: "Start here." },
    { offset: 1500, duration: 3000, text: "Use a cue." },
    { offset: 4600, duration: 1400, text: "Read it aloud." }
  ]
});

test("watch URLs restrict caption provider calls to actual YouTube IDs", () => {
  assert.equal(watchId("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=12s"), "jNQXAC9IVRw");
  assert.equal(watchId("https://www.example.com/watch?v=jNQXAC9IVRw"), null);
  assert.equal(watchId("https://www.youtube.com/shorts/jNQXAC9IVRw"), null);
  assert.equal(watchId("https://www.youtube.com/watch?v=../../secret"), null);
});

test("sorted cues preserve silence, exact starts and millisecond offsets", () => {
  assert.equal(track.language, "en");
  assert.equal(playingCue(track.cues, 1499), null);
  assert.equal(playingCue(track.cues, 1500).text, "Start here. Use a cue.");
  assert.equal(playingCue(track.cues, 4510), null);
  assert.equal(playingCue(track.cues, 4700).text, "Read it aloud.");
  assert.equal(playingCue(track.cues, 6000), null);
  assert.equal(clock(3627000), "01:00:27");
});

test("rejoins cut sentences, keeps short sentences together, and splits speaker changes", () => {
  const { cues } = buildTrack({ lang: "en", content: [
    { offset: 40000, duration: 1200, text: "They were talking about a" },
    { offset: 41200, duration: 4800, text: "million. So it's just a huge huge inflection. >> What's been driving that? >> First people are building" },
    { offset: 46000, duration: 1600, text: "their own tools." }
  ] });
  assert.deepEqual(cues.map(({ text }) => text), [
    "They were talking about a million. So it's just a huge huge inflection.",
    "What's been driving that?",
    "First people are building their own tools."
  ]);
  assert.equal(playingCue(cues, 41200), cues[0]);
  assert.equal(playingCue(cues, cues[1].start - 1), cues[0]);
  assert.equal(playingCue(cues, cues[1].start), cues[1]);
  assert.equal(playingCue(cues, 46000), cues[2]);
  assert.equal(playingCue(cues, 47600), null);
});

test("preserves a short reply and does not extend an unfinished cue over a clear pause", () => {
  const { cues } = buildTrack({ lang: "en", content: [
    { offset: 0, duration: 1000, text: "This was going to" },
    { offset: 2000, duration: 500, text: ">> Yes." },
    { offset: 4000, duration: 1000, text: "It worked." }
  ] });
  assert.equal(playingCue(cues, 1250), null);
  assert.equal(playingCue(cues, 2000).text, "Yes.");
  assert.equal(playingCue(cues, 3000), null);
});

test("breaks up long unpunctuated speech without leaving a final word alone", () => {
  const text = "People can build a small tool for their team this week and then share it with everyone who has the same problem tomorrow";
  const { cues } = buildTrack({ lang: "en", content: [{ offset: 1000, duration: 11000, text }] });
  assert.equal(cues.map((cue) => cue.text).join(" "), text);
  assert.ok(cues.at(-1).text.split(" ").length >= 5);
  assert.ok(cues.every(({ start, end }) => end - start <= 6400));
  assert.equal(cues[0].start, 1000);
  assert.equal(cues[1].start, cues[0].end);
  assert.equal(cues.at(-1).end, 12000);
});

test("keeps the closing clause together when the count crosses a source boundary", () => {
  const { cues } = buildTrack({ lang: "en", content: [
    { offset: 120000, duration: 8000, text: "How did this change? Think about how our teams take care of records for users all over the world and this time last year it was 8" },
    { offset: 128000, duration: 700, text: "million." }
  ] });
  const closing = playingCue(cues, 128100);
  assert.match(closing.text, /it was 8 million\.$/u);
  assert.equal(playingCue(cues, 127600), closing);
});

test("rebuilds an older cache locally and only reuses translations with a matching source and time", () => {
  const existing = {
    video: "vl7HiMdGfjo", language: "en", requestedLanguage: "en", revision: "older", savedAt: 123,
    cues: [
      { id: 0, start: 0, end: 1100, text: "They built a" },
      { id: 1, start: 1100, end: 2400, text: "million databases." },
      { id: 2, start: 5000, end: 6000, text: "Yes." }
    ],
    translated: { 0: "旧半句", 1: "旧续句", 2: "是的。" }
  };
  const refreshed = refreshCueLayout(existing);
  assert.deepEqual(refreshed.cues, [
    { id: 0, start: 0, end: 2400, text: "They built a million databases." },
    { id: 1, start: 5000, end: 6000, text: "Yes." }
  ]);
  assert.deepEqual(refreshed.translated, { 1: "是的。" });
  assert.notEqual(refreshed.revision, existing.revision);
  assert.equal(refreshed.savedAt, existing.savedAt);
  assert.equal(refreshCueLayout(refreshed), refreshed);
});

test("initial buffer targets 30 seconds, with bounds for slow responses and high playback rates", () => {
  assert.equal(bufferTarget(undefined, 1, 0), 30000);
  assert.equal(bufferTarget(30, 2, 400), 60000);
  assert.equal(bufferTarget(30, 1, 16000), 55000);
  assert.equal(bufferTarget(90, 2, 16000), 90000);
});

test("refill starts at the seek point and reuses cached or in-flight translations", () => {
  const cues = Array.from({ length: 100 }, (_, id) => ({
    id, start: id * 4000, end: id * 4000 + 3800, text: "One caption."
  }));
  assert.deepEqual(refillBatch(cues, {}, new Set(), 0, 30000), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(refillBatch(cues, { 10: "已缓存" }, new Set([11]), 41100, 55000), [12, 13]);
  assert.deepEqual(refillBatch(cues, {}, new Set(), 47900, 52000), [12]);
  assert.equal(refillBatch(cues, {}, new Set(), 0, 90000).length, 16);
});

test("translation responses are aligned by ID and tolerate missing and extra rows", () => {
  assert.deepEqual(alignTranslations(track.cues, {
    rows: [{ id: 2, zh: "回放" }, { id: 0, zh: "  开始 " }, { id: 9, zh: "忽略" }, { id: 2, zh: "重复" }]
  }), { 0: "开始", 2: "回放" });
});

test("caption requests prefer English by default and send the selected YouTube language", async (context) => {
  const languages = [];
  context.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.pathname, "/v1/transcript");
    languages.push(url.searchParams.get("lang"));
    return Response.json({ lang: "en", content: [{ offset: 0, duration: 1200, text: "Start here." }] });
  });
  await captions("test-key", "vl7HiMdGfjo");
  await captions("test-key", "vl7HiMdGfjo", null, "fr");
  assert.deepEqual(languages, ["en", "fr"]);
});

test("SRT exports cached bilingual content and preserves originals for untranslated lines", async () => {
  const blob = subtitleFile({ ...track, translated: { 0: "开始" } }, "both");
  const output = await blob.text();
  assert.match(output, /00:00:01,500 --> 00:00:04,500\nStart here\. Use a cue\.\n开始/u);
  assert.match(output, /00:00:04,600 --> 00:00:06,000\nRead it aloud\./u);
});
