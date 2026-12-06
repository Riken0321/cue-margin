import { preferencesKey } from "../lib/service.js";
import { legacyCaptionKeyId, readCaptionKeys } from "../lib/caption-keys.js";
import { normalizeTheme, themeKey } from "../lib/theme.js";
import { captionLanguage, clock, cueBefore, defaultCaptionLanguage, isVideoId, playingCue, validatedLead, watchId } from "../lib/timeline.js";
import { captionRequestStateKey, requestCaptionTrack } from "./caption-requests.js";
import * as store from "./store.js";
import * as provider from "./providers.js";
import { createWebActions } from "../web/background.js";

const playbackRequests = new Map();
let captionQueue = Promise.resolve();
const translationTasks = new Map();
const visionTasks = new Map();
const themeTabPrefix = "cueMargin.themeTab.";
const accessSet = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .then(() => true, () => false);

async function preferences() {
  if (!await accessSet) throw new Error("无法隔离扩展密钥，请更新浏览器后重试。");
  const data = await chrome.storage.local.get([preferencesKey, themeKey]);
  return { ...data[preferencesKey], theme: normalizeTheme(data[themeKey]) };
}

function requireKey(config, field, label) {
  const key = config[field];
  if (!key) throw new Error("请先在句标设置中填写 " + label + " API Key。");
  return key;
}

const web = createWebActions({
  readTheme: async () => (await preferences()).theme,
  translationKey: async () => requireKey(await preferences(), "translationKey", "DeepSeek"),
  translate: provider.translatePage
});

async function getTrack(video, language) {
  const requestKey = video + "/" + language;
  let running = playbackRequests.get(requestKey);
  if (running) return running;
  running = loadTrack(video, language).finally(() => playbackRequests.delete(requestKey));
  playbackRequests.set(requestKey, running);
  return running;
}

async function loadTrack(video, language) {
  const existing = await store.readTrack(video, language);
  if (existing?.cues?.length) return { phase: "ready", track: existing };
  const queued = captionQueue.then(() => loadUncachedTrack(video, language, existing));
  captionQueue = queued.catch(() => {});
  return queued;
}

async function loadUncachedTrack(video, language, existing) {
  const keys = readCaptionKeys(await preferences());
  if (!keys.length) throw new Error("请先在句标设置中填写 Supadata API Key。");
  const { [captionRequestStateKey]: state } = await chrome.storage.local.get(captionRequestStateKey);
  const priorJob = existing?.job && Date.now() - existing.savedAt < 30 * 60 * 1000
    ? { id: existing.job, keyId: existing.jobKeyId || legacyCaptionKeyId }
    : null;
  const clearJob = () => store.writeTrack({ video, requestedLanguage: language, savedAt: Date.now() });
  let reply;
  try {
    reply = await requestCaptionTrack(keys, video, language, {
      job: priorJob,
      state,
      saveState: (updated) => chrome.storage.local.set({ [captionRequestStateKey]: updated }),
      clearJob
    });
  } catch (error) {
    if (priorJob && /任务失败|（404）/u.test(error.message)) {
      await clearJob();
    }
    throw error;
  }
  const { result, keyId } = reply;
  if (result.job) {
    const sameJob = result.job === priorJob?.id && keyId === priorJob.keyId;
    await store.writeTrack({
      video, requestedLanguage: language, job: result.job, jobKeyId: keyId,
      savedAt: sameJob ? existing.savedAt : Date.now()
    });
    return { phase: "pending" };
  }
  const track = { video, requestedLanguage: language, revision: crypto.randomUUID(), savedAt: Date.now(), ...result, translated: {} };
  await store.writeTrack(track);
  await store.trimTracks();
  return { phase: "ready", track };
}

async function translateBatch(video, language, revision, ids) {
  if (!Array.isArray(ids) || ids.length > 16 || !ids.every(Number.isInteger)) {
    throw new Error("字幕批次无效。");
  }
  const track = await store.readTrack(video, language);
  if (!track?.cues || track.revision !== revision) throw new Error("字幕已有更新，请重新加载。");
  const selected = [...new Set(ids)].map((id) => track.cues[id]).filter(Boolean);
  if (selected.some(({ id }) => !track.translated[id])) {
    const key = requireKey(await preferences(), "translationKey", "DeepSeek");
    const current = await store.readTrack(video, language);
    if (current?.revision !== revision) throw new Error("字幕已有更新，请重新加载。");
    const missing = selected.filter(({ id }) => !current.translated[id]);
    const nameFor = (id) => revision + "/" + id;
    const fresh = missing.filter(({ id }) => !translationTasks.has(nameFor(id)));
    if (fresh.length) {
      const work = provider.translate(key, fresh)
        .then((translated) => store.addTranslations(video, language, revision, translated))
        .finally(() => fresh.forEach(({ id }) => translationTasks.delete(nameFor(id))));
      for (const { id } of fresh) translationTasks.set(nameFor(id), work);
    }
    await Promise.all(new Set(missing.map(({ id }) => translationTasks.get(nameFor(id)))));
  }
  const updated = await store.readTrack(video, language);
  if (updated?.revision !== revision) throw new Error("字幕已有更新，请重新加载。");
  return Object.fromEntries(selected.filter(({ id }) => updated.translated[id]).map(({ id }) => [id, updated.translated[id]]));
}

function validImage(value) {
  return typeof value === "string" && value.length <= 165000 &&
    /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/u.test(value);
}

async function createClip(video, language, message) {
  if (!Number.isFinite(message.at) || message.at < 0 || message.at > 1000000000) {
    throw new Error("播放时间无效。");
  }
  const at = Math.round(message.at);
  const track = await store.readTrack(video, language);
  const cues = track?.cues || [];
  const previous = cues[cueBefore(cues, at)];
  const cue = playingCue(cues, at) || (previous && at - previous.end <= 1800 ? previous : null);
  const clip = {
    id: crypto.randomUUID(),
    video,
    title: typeof message.title === "string" ? message.title.trim().slice(0, 200) : "",
    kind: message.kind === "question" ? "question" : "moment",
    at,
    rewind: cue?.start ?? Math.max(0, at - 2500),
    source: cue?.text || "",
    translated: track?.translated?.[cue?.id] || "",
    image: validImage(message.image) ? message.image : null,
    memo: "",
    savedAt: Date.now()
  };
  await store.addClip(clip);
  return clip;
}

async function recognize(id) {
  const clip = await store.readClip(id);
  if (!clip?.image) throw new Error("请先保存一张画面。");
  if (clip.words) return clip;
  if (!visionTasks.has(id)) {
    const work = (async () => {
      const key = requireKey(await preferences(), "translationKey", "DeepSeek");
      const words = await provider.frameWords(key, clip.image);
      return store.updateClip(id, { words });
    })().finally(() => visionTasks.delete(id));
    visionTasks.set(id, work);
  }
  return visionTasks.get(id);
}

async function review(video, language, message) {
  const track = await store.readTrack(video, language);
  const cues = track?.cues;
  if (!cues?.length) throw new Error("请先载入原字幕。");
  const key = requireKey(await preferences(), "translationKey", "DeepSeek");
  if (message.action === "review.explain") {
    const line = cues[message.cue];
    if (!line || !Number.isInteger(message.cue)) throw new Error("请选择要解释的一句字幕。");
    const neighborhood = cues.slice(Math.max(0, line.id - 2), line.id + 3).map(({ text }) => text);
    return provider.explain(key, line.text, neighborhood);
  }
  const stride = Math.max(1, Math.ceil(cues.length / 140));
  const excerpt = cues.filter((_, index) => index % stride === 0)
    .map(({ start, text }) => clock(start) + "  " + text).join("\n").slice(0, 22000);
  return provider.outline(key, excerpt);
}

async function act(message, sender) {
  if (message.action.startsWith("web.")) return web.act(message, sender);
  if (sender.id !== chrome.runtime.id || !watchId(sender.url)) throw new Error("这条操作需要从 YouTube 播放页发起。");
  if (message.action === "preferences.open") {
    await chrome.runtime.openOptionsPage();
    return null;
  }
  if (message.action === "preferences.read") {
    if (sender.frameId === 0 && Number.isInteger(sender.tab?.id)) {
      await chrome.storage.session.set({ [themeTabPrefix + sender.tab.id]: true }).catch(() => {});
    }
    const config = await preferences();
    return {
      ready: readCaptionKeys(config).length > 0,
      canTranslate: Boolean(config.translationKey),
      leadSeconds: validatedLead(config.leadSeconds),
      theme: config.theme
    };
  }
  if (message.action === "theme.set") {
    const theme = normalizeTheme(message.theme);
    if (theme !== message.theme) throw new Error("请选择可用的主题。");
    await chrome.storage.local.set({ [themeKey]: theme });
    return theme;
  }

  const video = message.video;
  if (!isVideoId(video)) throw new Error("当前页面没有可播放的 YouTube 视频。");
  const language = captionLanguage(message.language) || defaultCaptionLanguage;
  switch (message.action) {
    case "track.cached": {
      const track = await store.readTrack(video, language);
      return track?.cues?.length ? track : null;
    }
    case "track.get":
      return getTrack(video, language);
    case "track.translate":
      return translateBatch(video, language, message.revision, message.ids);
    case "clips.read":
      return store.listClips(message.all === true ? null : video);
    case "clips.add":
      return createClip(video, language, message);
    case "clips.edit":
      return store.updateClip(String(message.id), { memo: String(message.memo ?? "").trim().slice(0, 2400) });
    case "clips.delete":
      await store.deleteClip(String(message.id));
      return null;
    case "clips.clear":
      await store.clearClips(message.all === true ? null : video);
      return null;
    case "clips.words":
      return recognize(String(message.id));
    case "review.explain":
    case "review.outline":
      return review(video, language, message);
    default:
      throw new Error("句标没有这项操作。");
  }
}

async function refreshThemeTabs() {
  const entries = await chrome.storage.session.get();
  const tabs = Object.keys(entries).filter((key) => key.startsWith(themeTabPrefix));
  await Promise.allSettled(tabs.map((key) => chrome.tabs.sendMessage(
    Number(key.slice(themeTabPrefix.length)), { action: "theme.changed" }, { frameId: 0 }
  )));
}

chrome.storage.local.onChanged.addListener((changes) => {
  if (!changes[themeKey]) return;
  void refreshThemeTabs().catch(() => {});
  void web.updateTheme(normalizeTheme(changes[themeKey].newValue)).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(themeTabPrefix + tabId).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (typeof message?.action !== "string") return;
  void act(message, sender).then(
    (value) => respond({ ok: true, value }),
    (error) => respond({
      ok: false,
      error: error.name === "QuotaExceededError" ? "本地空间不足，请先导出并清理旧片段。" : error.message
    })
  );
  return true;
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") void chrome.runtime.openOptionsPage();
});

function isYouTubeTab(tab) {
  return tab?.url?.startsWith("https://www.youtube.com/");
}

chrome.action.onClicked.addListener((tab) => {
  if (isYouTubeTab(tab)) {
    void chrome.runtime.openOptionsPage();
    return;
  }
  void web.open(tab).catch((error) => console.warn("句标网页工作台无法打开。", error));
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "translate-web" || isYouTubeTab(tab)) return;
  void web.open(tab, { shortcut: true }).catch((error) => console.warn("句标快捷键无法打开工作台。", error));
});
