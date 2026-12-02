import { send } from "../lib/service.js";
import {
  bufferTarget, captionLanguage, defaultCaptionLanguage, matchesCaptionLanguage,
  playingCue, refillBatch, upcomingCues, watchId
} from "../lib/timeline.js";
import { notesZip, offerDownload, subtitleFile } from "../lib/export.js";
import { defaultTheme, normalizeTheme } from "../lib/theme.js";
import { mountDesk, mountPlayer } from "./view.js";

const mediaEvents = ["timeupdate", "durationchange", "play", "pause", "ratechange", "seeking", "seeked", "loadedmetadata"];
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const takesText = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";

function sessionFor(video) {
  return {
    video,
    language: defaultCaptionLanguage,
    nativeLanguage: "",
    trackGeneration: 0,
    track: null,
    loading: false,
    trackError: "",
    mode: "original",
    overlay: false,
    clips: [],
    saving: false,
    leadSeconds: 30,
    latency: 0,
    translateError: "",
    retries: 0,
    retryAt: 0,
    delayed: new Map(),
    requests: new Set(),
    prioritizePlayback: false
  };
}

function picture(video) {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return null;
  try {
    const ratio = Math.min(1, 680 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(video.videoWidth * ratio));
    canvas.height = Math.max(1, Math.floor(video.videoHeight * ratio));
    const drawing = canvas.getContext("2d", { alpha: false });
    if (!drawing) return null;
    drawing.drawImage(video, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.72, 0.56]) {
      const data = canvas.toDataURL("image/webp", quality);
      if (data.length <= 165000) return data;
    }
  } catch {
    // A cross-origin or protected frame can still be saved as a time marker.
  }
  return null;
}

class Workspace {
  constructor(sheet) {
    this.session = null;
    this.media = null;
    this.player = null;
    this.open = false;
    this.following = true;
    this.allClips = false;
    this.clipRead = 0;
    this.reviewRead = 0;
    this.title = "";
    this.theme = defaultTheme;
    this.themeRequest = 0;
    this.themeSaving = false;
    this.preferencesRequest = 0;
    this.desk = mountDesk(sheet, {
      open: (value) => this.showDesk(value),
      settings: () => this.withFeedback(() => send("preferences.open")),
      theme: (value) => this.chooseTheme(value),
      seek: (time, play) => this.jump(time, play),
      play: () => this.play(),
      mode: (mode) => this.chooseMode(mode),
      follow: (value) => this.follow(value),
      capture: (kind) => this.capture(kind),
      filter: (all) => { this.allClips = all; void this.refreshClips(this.session); },
      edit: (id, memo) => this.changeClip("clips.edit", { id, memo }),
      remove: (id) => this.changeClip("clips.delete", { id }),
      clearClips: (all, video) => {
        if (video !== this.session?.video || video !== watchId(location.href)) return false;
        return this.changeClip("clips.clear", { all }, all ? "已清空全部回看片段" : "已清空当前视频的回看片段");
      },
      words: (id) => this.changeClip("clips.words", { id }),
      review: (kind) => this.review(kind),
      exportClips: () => this.exportClips(),
      exportSubtitles: () => this.exportSubtitles()
    });
    this.screen = mountPlayer(sheet, () => this.flipOverlay());
    this.mediaChange = (event) => {
      const current = this.session;
      if (current && ["seeking", "ratechange"].includes(event.type)) {
        current.prioritizePlayback = true;
      }
      this.tick();
    };
    this.pollPage = () => this.scan();
    window.addEventListener("yt-navigate-finish", this.pollPage, true);
    window.addEventListener("popstate", this.pollPage);
    window.addEventListener("focus", () => { void this.readPreferences(this.session); });
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (sender.id === chrome.runtime.id && message?.action === "theme.changed") {
        void this.readPreferences(this.session);
      }
    });
    window.addEventListener("keydown", (event) => this.keys(event), true);
    setInterval(this.pollPage, 700);
    this.scan();
  }

  position() {
    return Number.isFinite(this.media?.currentTime) ? Math.round(this.media.currentTime * 1000) : 0;
  }

  duration() {
    return Number.isFinite(this.media?.duration) ? Math.round(this.media.duration * 1000) : 0;
  }

  isAdvertisement() {
    return Boolean(this.player?.classList.contains("ad-showing"));
  }

  scan() {
    const video = watchId(location.href);
    const previous = this.session?.video || null;
    if (video !== previous) {
      this.session = video ? sessionFor(video) : null;
      this.title = "";
      this.reviewRead += 1;
      this.desk.closeResult();
      this.desk.captureNotice.hide();
      this.screen.captureNotice.hide();
      this.desk.setMode("original");
      this.desk.setTrack(null);
      this.desk.setBuffer("");
      this.desk.setClips([], video);
      this.screen.setEnabled(false);
      this.screen.caption("", "", false);
      this.screen.message("");
      if (this.session) {
        this.desk.setTitle("");
        this.showTrackState(this.session);
        void this.readPreferences(this.session);
        void this.restoreTrack(this.session);
        if (this.open) void this.refreshClips(this.session);
      }
    }
    this.desk.show(Boolean(video));
    const media = video && document.querySelector("#movie_player video.html5-main-video, video.html5-main-video, video");
    if (this.media !== media) {
      for (const event of mediaEvents) this.media?.removeEventListener(event, this.mediaChange);
      this.media = media || null;
      for (const event of mediaEvents) this.media?.addEventListener(event, this.mediaChange);
    }
    this.player = this.media?.closest("#movie_player, .html5-video-player") || this.media?.parentElement || null;
    this.screen.attach(this.player);
    this.followNativeLanguage();
    const title = document.title.replace(/\s*-\s*YouTube$/iu, "").trim();
    if (video && title && title !== this.title) {
      this.title = title;
      this.desk.setTitle(title);
    }
    this.tick();
  }

  followNativeLanguage() {
    const session = this.session;
    if (!session || !this.player || this.isAdvertisement()) return;
    session.nativeLanguage = captionLanguage(this.screen.captionLanguage());
    const language = session.nativeLanguage || defaultCaptionLanguage;
    if (language === session.language) return;

    const reload = session.overlay || (this.open && (session.track || session.loading || session.trackError));
    session.language = language;
    session.trackGeneration += 1;
    session.track = null;
    session.loading = false;
    session.trackError = "";
    session.translateError = "";
    session.retries = 0;
    session.retryAt = 0;
    session.requests.clear();
    session.delayed.clear();
    this.desk.setTrack(null);
    this.desk.setBuffer("");
    this.screen.caption("", "", false);
    this.showTrackState(session);
    if (reload) void this.loadTrack(session);
    else void this.restoreTrack(session);
  }

  async readPreferences(session) {
    if (!session) return;
    const request = ++this.preferencesRequest;
    const themeRequest = this.themeSaving ? null : this.themeRequest;
    try {
      const settings = await send("preferences.read");
      if (this.session !== session || request !== this.preferencesRequest) return;
      if (themeRequest === this.themeRequest) this.setTheme(settings.theme);
      session.leadSeconds = settings.leadSeconds;
      if (settings.canTranslate && /填写 DeepSeek/u.test(session.translateError)) {
        session.translateError = "";
        this.showTrackState(session);
      }
      this.tick();
    } catch {
      // Operations that require a key surface the specific settings error.
    }
  }

  setTheme(value) {
    this.theme = normalizeTheme(value);
    this.desk.setTheme(this.theme);
    this.screen.setTheme(this.theme);
  }

  async chooseTheme(value) {
    const request = ++this.themeRequest;
    this.themeSaving = true;
    const theme = await send("theme.set", { theme: value }).catch(() => null);
    if (request !== this.themeRequest) return;
    this.themeSaving = false;
    this.setTheme(theme || this.theme);
    if (!theme) {
      this.notify("主题未保存，请重试。");
    }
    void this.readPreferences(this.session);
  }

  async restoreTrack(session) {
    const { language, trackGeneration } = session;
    try {
      const cached = await send("track.cached", { video: session.video, language });
      if (this.session === session && trackGeneration === session.trackGeneration &&
        cached && !session.track && !session.loading) this.installTrack(session, cached);
    } catch {
      // The explicit load action can still report why a track is unavailable.
    }
  }

  installTrack(session, track) {
    session.track = track;
    session.trackError = "";
    session.translateError = "";
    session.prioritizePlayback = true;
    if (this.open) this.desk.setTrack(track);
    this.showTrackState(session);
    this.tick();
  }

  showDesk(open) {
    this.open = open;
    this.desk.setOpen(open);
    const session = this.session;
    if (!open || !session) return;
    this.desk.setTrack(session.track);
    this.showTrackState(session);
    void this.refreshClips(session);
    void this.readPreferences(session);
    this.tick();
  }

  showTrackState(session) {
    if (this.session !== session) return;
    if (session.loading) {
      this.desk.setState("正在读取视频原字幕…");
    } else if (session.translateError && session.mode !== "original") {
      this.desk.setState(session.translateError, "重试翻译", () => {
        session.translateError = "";
        session.retries = 0;
        session.retryAt = 0;
        session.delayed.clear();
        this.showTrackState(session);
        this.tick();
      });
    } else if (session.trackError) {
      this.desk.setState(session.trackError, "重试", () => this.loadTrack(session));
    } else if (!session.track) {
      this.desk.setState("读取这个视频已有的字幕。", "载入字幕", () => this.loadTrack(session));
    } else {
      this.desk.setState("");
    }
  }

  async loadTrack(session) {
    if (session.loading || session.track) return;
    const { language, trackGeneration } = session;
    const isCurrent = () => this.session === session && trackGeneration === session.trackGeneration;
    session.loading = true;
    session.trackError = "";
    this.showTrackState(session);
    if (session.overlay) this.screen.message("正在读取原字幕…", 0);
    const started = performance.now();
    try {
      while (isCurrent()) {
        const response = await send("track.get", { video: session.video, language });
        if (!isCurrent()) return;
        if (response.phase === "ready") {
          session.loading = false;
          if (session.overlay) this.screen.message("");
          this.installTrack(session, response.track);
          return;
        }
        if (performance.now() - started > 45000) throw new Error("字幕仍在准备，稍后点重试即可继续读取。");
        await wait(1700);
      }
    } catch (error) {
      if (isCurrent()) {
        session.trackError = error.message;
        if (session.overlay) this.screen.message(error.message, 7000);
      }
    } finally {
      if (isCurrent()) {
        session.loading = false;
        this.showTrackState(session);
      }
    }
  }

  async flipOverlay() {
    const session = this.session;
    if (!session) return;
    session.overlay = !session.overlay;
    this.screen.setEnabled(session.overlay);
    if (!session.overlay) {
      this.screen.message("");
      this.tick();
      return;
    }
    if (session.mode === "original") {
      session.mode = "both";
      this.desk.setMode("both");
    }
    session.translateError = "";
    session.retries = 0;
    session.retryAt = 0;
    session.delayed.clear();
    this.followNativeLanguage();
    await this.readPreferences(session);
    if (this.session !== session || !session.overlay) return;
    this.showTrackState(session);
    if (!session.track) void this.loadTrack(session);
    this.tick();
  }

  chooseMode(mode) {
    const session = this.session;
    if (!session) return;
    session.mode = mode;
    this.desk.setMode(mode);
    this.showTrackState(session);
    if (!session.track && mode !== "original") void this.loadTrack(session);
    if (mode !== "original") void this.readPreferences(session);
    this.tick();
  }

  follow(enabled) {
    this.following = enabled;
    this.desk.setFollow(enabled);
    this.tick();
  }

  tick() {
    const session = this.session;
    if (!session) return;
    const time = this.position();
    if (this.open) this.desk.setTime(time, this.duration(), this.media?.paused ?? true);
    const show = !this.isAdvertisement() && Boolean(this.media);
    const cue = show && session.track ? playingCue(session.track.cues, time) : null;
    if (this.open) this.desk.focusCue(cue?.id, this.following);
    const translation = session.track?.translated[cue?.id] || "";
    const onScreen = session.overlay && show && Boolean(session.track);
    const useNativeSource = onScreen && session.nativeLanguage &&
      !matchesCaptionLanguage(session.track.language, session.nativeLanguage);
    const original = useNativeSource ? this.screen.nativeCaptionText() : (cue?.text || "");
    const source = !onScreen || (session.mode === "zh" && translation) ? "" : original;
    const deskEdge = this.open && onScreen && !document.fullscreenElement ? this.desk.top() : null;
    const clearance = deskEdge === null ? 0 : this.player.getBoundingClientRect().bottom - deskEdge + 10;
    this.screen.keepAbove(Math.max(0, clearance));
    this.screen.caption(source, onScreen && session.mode !== "original" ? translation : "",
      onScreen && (!useNativeSource || Boolean(original)));

    const shouldTranslate = show && session.track && session.mode !== "original" &&
      !/^zh(?:$|-)/u.test(session.track.language) && (session.overlay || this.open);
    if (!shouldTranslate) {
      if (this.open) this.desk.setBuffer("");
      return;
    }
    const target = bufferTarget(session.leadSeconds, this.media.playbackRate, session.latency);
    this.updateBufferLabel(session, time, target);
    if (!session.translateError && performance.now() >= session.retryAt) this.schedule(session, time, target);
  }

  updateBufferLabel(session, time, target) {
    if (!this.open) return;
    const lookAhead = upcomingCues(session.track.cues, time, time + target);
    let last = time;
    for (const cue of lookAhead) {
      if (!session.track.translated[cue.id]) break;
      last = Math.max(last, cue.end);
    }
    const ahead = Math.max(0, Math.floor((last - time) / 1000));
    const status = lookAhead.length === 0 ? "" : session.translateError ? "译文待重试" :
      ahead > 0 ? "已备 " + ahead + " 秒译文" : "等候译文";
    this.desk.setBuffer(status);
  }

  schedule(session, time, target) {
    const mayStartAfterSeek = session.prioritizePlayback &&
      [...session.requests].every((work) => Math.abs(work.at - time) > 4000);
    if (session.requests.size >= (mayStartAfterSeek ? 2 : 1)) return;

    const pending = new Set();
    for (const work of session.requests) work.ids.forEach((id) => pending.add(id));
    const now = performance.now();
    for (const [id, until] of session.delayed) {
      if (until > now) pending.add(id);
      else session.delayed.delete(id);
    }
    const { cues, translated } = session.track;
    const ids = refillBatch(cues, translated, pending, time, time + target);
    session.prioritizePlayback = false;
    if (!ids.length) return;
    const work = { ids, at: time };
    session.requests.add(work);
    void this.loadTranslations(session, work);
  }

  async loadTranslations(session, work) {
    const started = performance.now();
    const { language, track } = session;
    const isCurrent = () => this.session === session && track === session.track;
    try {
      const values = await send("track.translate", {
        video: session.video, language, revision: track.revision, ids: work.ids
      });
      if (!isCurrent()) return;
      Object.assign(session.track.translated, values);
      if (this.open) this.desk.updateTranslations(values);
      const spent = performance.now() - started;
      session.latency = session.latency ? session.latency * 0.7 + spent * 0.3 : spent;
      session.retries = 0;
      session.retryAt = 0;
      for (const id of work.ids) {
        if (!values[id]) session.delayed.set(id, performance.now() + 16000);
      }
    } catch (error) {
      if (isCurrent()) {
        if (session.retries < 2 && /无法连接|响应超时|过于频繁|（5\d{2}）/u.test(error.message)) {
          session.retries += 1;
          session.retryAt = performance.now() + 2500 * session.retries;
        } else {
          session.translateError = error.message;
          this.showTrackState(session);
          if (session.overlay) this.screen.message(error.message, 6000);
        }
      }
    } finally {
      session.requests.delete(work);
      this.tick();
    }
  }

  jump(milliseconds, play = false) {
    if (!this.media || this.isAdvertisement()) return;
    this.media.currentTime = milliseconds / 1000;
    if (play) void this.media.play().catch(() => {});
    this.tick();
  }

  play() {
    if (!this.media) return;
    if (this.media.paused) void this.media.play().catch(() => {});
    else this.media.pause();
  }

  keys(event) {
    const target = event.composedPath()[0];
    if (!this.session || !this.media || event.repeat || event.isComposing || event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || target?.closest?.(takesText)) return;
    const key = event.key.toLowerCase();
    if (key !== "n" && key !== "b") return;
    if (!this.open && !this.player?.contains(target) && !this.desk.ownsFocus(target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!this.desk.isConfirming()) void this.capture(key === "b" ? "question" : "moment");
  }

  notify(text) {
    if (this.open) this.desk.message(text);
    else this.screen.message(text);
  }

  confirmCapture(clip) {
    const inFullscreen = document.fullscreenElement?.contains(this.player);
    const [active, inactive] = inFullscreen ? [this.screen, this.desk] : [this.desk, this.screen];
    inactive.captureNotice.hide();
    active.captureNotice.show(clip);
  }

  async withFeedback(action) {
    try {
      await action();
      return true;
    } catch (error) {
      this.notify(error.message);
      return false;
    }
  }

  async capture(kind) {
    const session = this.session;
    if (!session || session.saving || !this.media) return;
    if (this.isAdvertisement()) return this.notify("等视频重新播放再记片段。");
    session.saving = true;
    const at = this.position();
    const image = picture(this.media);
    await this.withFeedback(async () => {
      const clip = await send("clips.add", { video: session.video, language: session.language, at, kind, image, title: this.title });
      if (this.session !== session) return;
      this.confirmCapture(clip);
      if (this.open) await this.refreshClips(session);
    });
    session.saving = false;
  }

  async refreshClips(session) {
    if (!session) return;
    const request = ++this.clipRead;
    await this.withFeedback(async () => {
      const clips = await send("clips.read", { video: session.video, all: this.allClips });
      if (this.session !== session || request !== this.clipRead) return;
      session.clips = clips;
      this.desk.setClips(clips, session.video);
    });
  }

  async changeClip(action, fields, confirmation) {
    const session = this.session;
    if (!session) return false;
    return this.withFeedback(async () => {
      await send(action, { video: session.video, ...fields });
      if (this.session !== session) return;
      if (confirmation) this.notify(confirmation);
      await this.refreshClips(session);
    });
  }

  async review(kind) {
    const session = this.session;
    if (!session?.track) return this.notify("请先载入字幕。");
    const cue = playingCue(session.track.cues, this.position());
    if (kind === "explain" && !cue) return this.notify("回到正在说话的字幕再点击讲解。");
    const request = ++this.reviewRead;
    const output = this.desk.showResult(kind === "explain" ? "当前字幕讲解" : "复习提纲", "正在整理…");
    try {
      const reply = await send("review." + kind, { video: session.video, language: session.language, cue: cue?.id });
      if (request === this.reviewRead) output(reply);
    } catch (error) {
      if (request === this.reviewRead) output(error.message);
    }
  }

  exportSubtitles() {
    const session = this.session;
    if (!session?.track) return this.notify("请先载入字幕。");
    offerDownload(subtitleFile(session.track, session.mode), "cuemargin-" + session.video + ".srt");
  }

  async exportClips() {
    const session = this.session;
    if (!session) return;
    await this.withFeedback(async () => {
      const clips = await send("clips.read", { video: session.video, all: this.allClips });
      if (this.session !== session) return;
      if (!clips.length) return this.notify("这个范围里还没有片段。");
      offerDownload(notesZip(clips), "cuemargin-clips-" + new Date().toISOString().slice(0, 10) + ".zip");
    });
  }
}

export async function start() {
  const sheets = await Promise.all(["lib/theme.css", "watch/workspace.css"].map(async (path) => {
    const response = await fetch(chrome.runtime.getURL(path));
    if (!response.ok) throw new Error("无法加载学习台样式。");
    return response.text();
  }));
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(sheets.join("\n"));
  return new Workspace(sheet);
}
