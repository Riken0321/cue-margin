import { clock, watchId, watchLink } from "../lib/timeline.js";
import { mountThemePicker } from "../lib/theme.js";

const layout = `
  <button class="launcher" type="button"><i class="mark" aria-hidden="true"></i><span>句标</span><span class="launcher-label">学习台</span></button>
  <aside class="studio" aria-label="句标学习台" hidden>
    <header class="masthead">
      <div class="brand"><i class="mark" aria-hidden="true"></i><strong>句标</strong><span lang="en">CueMargin</span></div>
      <div class="video-title"></div>
      <div class="mast-actions">
        <details class="theme-menu">
          <summary class="theme-toggle"><span class="theme-sample" aria-hidden="true"></span>主题</summary>
          <div class="theme-popover"><fieldset class="theme-picker" aria-label="配色主题"></fieldset></div>
        </details>
        <button data-act="settings">设置</button><button data-act="close" aria-label="收起学习台">收起 <span aria-hidden="true">↓</span></button>
      </div>
    </header>
    <div class="desk">
      <section class="reading" aria-labelledby="caption-label">
        <div class="column-head">
          <h2 id="caption-label">字幕轨</h2>
          <div class="reading-actions">
            <select class="mode" aria-label="字幕语言"><option value="original">原文</option><option value="both">双语</option><option value="zh">中文</option></select>
            <button class="follow" aria-pressed="true">跟随</button>
          </div>
        </div>
        <div class="reader-tools">
          <input class="search" type="search" placeholder="查找字幕" aria-label="查找字幕">
          <div>
            <button data-act="explain" title="讲解当前播放的字幕">讲解</button>
            <button data-act="outline">复习提纲</button>
            <button data-act="subtitles">导出 SRT</button>
          </div>
        </div>
        <div class="track-state"><p class="track-hint" role="status"></p><button class="load" type="button">载入字幕</button></div>
        <div class="timeline" tabindex="0" aria-label="按时间浏览字幕"></div>
      </section>
      <section class="collection" aria-labelledby="clip-label">
        <div class="column-head">
          <h2 id="clip-label">回看片段 <span class="clip-count"></span></h2>
          <select class="clip-filter" aria-label="片段范围"><option value="video">当前视频</option><option value="all">全部片段</option></select>
        </div>
        <div class="clip-tools">
          <button class="primary" data-act="pin" title="N"><span aria-hidden="true">＋</span> 记片段</button>
          <button data-act="question" title="B">记疑问</button>
          <button data-act="export" title="导出 Markdown 和截图">导出</button>
          <button type="button" data-act="clear-clips" title="清空当前列表" disabled>清空</button>
        </div>
        <div class="clip-list"></div>
      </section>
    </div>
    <footer class="transport">
      <button class="play" aria-label="播放" type="button">▶</button>
      <output class="elapsed">00:00</output>
      <input class="scrub" type="range" min="0" max="1" value="0" aria-label="跳转视频时间">
      <output class="duration">00:00</output>
      <span class="buffer"></span>
    </footer>
    <p class="toast" role="status" hidden></p>
  </aside>
  <dialog aria-labelledby="dialog-label">
    <div class="dialog-head"><h2 id="dialog-label"></h2><button type="button" data-act="dialog-close" aria-label="关闭弹窗">关闭</button></div>
    <div class="dialog-content"></div>
  </dialog>`;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function mountCaptureNotice(shadow) {
  const status = element("div", "capture-notice");
  status.setAttribute("role", "status");
  const card = element("div", "capture-card");
  const icon = element("span", "capture-check");
  icon.setAttribute("aria-hidden", "true");
  const copy = element("div");
  const title = element("strong", "capture-title");
  const detail = element("p", "capture-detail");
  copy.append(title, detail);
  card.append(icon, copy);
  card.hidden = true;
  status.append(card);
  shadow.append(status);
  let timer;

  function hide() {
    clearTimeout(timer);
    card.hidden = true;
  }

  return {
    show(clip) {
      clearTimeout(timer);
      title.textContent = clip.kind === "question" ? "疑问已保存" : "片段已保存";
      detail.textContent = clip.image ? "" : "已记录播放位置";
      detail.hidden = Boolean(clip.image);
      card.hidden = false;
      timer = setTimeout(hide, 4000);
    },
    hide
  };
}

export function mountDesk(sheet, actions) {
  const host = document.createElement("cue-margin-desk");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sheet];
  shadow.innerHTML = layout;
  const captureNotice = mountCaptureNotice(shadow);
  document.documentElement.append(host);
  const find = (query) => shadow.querySelector(query);
  const studio = find(".studio");
  const timeline = find(".timeline");
  const clipList = find(".clip-list");
  const dialog = find("dialog");
  const launcher = find(".launcher");
  const modeSelect = find(".mode");
  const search = find(".search");
  const load = find(".load");
  const follow = find(".follow");
  const scrub = find(".scrub");
  const toast = find(".toast");
  const hint = find(".track-hint");
  const trackState = find(".track-state");
  const clipFilter = find(".clip-filter");
  const clearClips = find('[data-act="clear-clips"]');
  const title = find(".video-title");
  const play = find(".play");
  const elapsedLabel = find(".elapsed");
  const durationLabel = find(".duration");
  const bufferLabel = find(".buffer");
  const clipCount = find(".clip-count");
  const themeMenu = find(".theme-menu");
  const themeToggle = find(".theme-toggle");
  const themeSample = find(".theme-toggle .theme-sample");
  const setPickerTheme = mountThemePicker(find(".theme-picker"), actions.theme);
  const dialogTitle = find("#dialog-label");
  const dialogContent = find(".dialog-content");
  const timeButtons = new Map();
  let selected = null;
  let track = null;
  let toastTimer;
  let hasClips = false;
  let clearingClips = false;

  function updateClearButton() {
    clearClips.disabled = clearingClips || !hasClips;
  }

  function buildCue(cue) {
    const row = element("article", "cue");
    row.dataset.cue = cue.id;
    const timestamp = element("button", "time-link", clock(cue.start));
    timestamp.type = "button";
    timestamp.title = "跳到 " + clock(cue.start);
    timestamp.addEventListener("click", () => actions.seek(cue.start));
    const text = element("div", "lines");
    const translated = track.translated[cue.id];
    text.append(element("p", "source", cue.text), element("p", "translation", translated));
    row.classList.toggle("has-translation", Boolean(translated));
    row.append(timestamp, text);
    timeButtons.set(cue.id, row);
    return row;
  }

  function renderCues() {
    selected = null;
    timeButtons.clear();
    const query = search.value.toLocaleLowerCase().trim();
    if (!track) {
      timeline.replaceChildren();
      timeline.hidden = true;
      return;
    }
    const fragment = document.createDocumentFragment();
    let found = 0;
    for (const cue of track.cues) {
      if (query && !cue.text.toLocaleLowerCase().includes(query) && !track.translated[cue.id]?.includes(query)) continue;
      fragment.append(buildCue(cue));
      found += 1;
    }
    if (!found) fragment.append(element("p", "empty", "没有匹配的字幕。"));
    timeline.replaceChildren(fragment);
    timeline.scrollTop = 0;
    timeline.hidden = false;
  }

  function openDialog(name, body, descriptionId = "") {
    dialogTitle.textContent = name;
    dialogContent.replaceChildren(body);
    dialog.classList.toggle("confirm-dialog", Boolean(descriptionId));
    if (descriptionId) dialog.setAttribute("aria-describedby", descriptionId);
    else dialog.removeAttribute("aria-describedby");
    if (!dialog.open) dialog.showModal();
  }

  function confirmDeletion(name, detail, label, action) {
    const body = element("div");
    const description = element("p", "confirm-description", detail);
    description.id = "confirm-description";
    const buttons = element("div", "confirm-actions");
    const cancel = element("button", "confirm-cancel", "取消");
    const confirm = element("button", "confirm-delete", label);
    cancel.type = "button";
    confirm.type = "button";
    cancel.autofocus = true;
    cancel.addEventListener("click", () => dialog.close());
    confirm.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      dialog.close();
      void action();
    });
    buttons.append(cancel, confirm);
    body.append(description, buttons);
    openDialog(name, body, description.id);
    cancel.focus();
  }

  function buildClip(clip, current) {
    const article = element("article", "clip");
    const information = element("div", "clip-time");
    if (clip.video === current) {
      const jump = element("button", "time-link", clock(clip.rewind));
      jump.title = "播放片段";
      jump.addEventListener("click", () => actions.seek(clip.rewind, true));
      information.append(jump);
    } else {
      const jump = element("a", "time-link", clock(clip.rewind));
      jump.href = watchLink(clip.video, clip.rewind);
      jump.target = "_blank";
      jump.rel = "noopener noreferrer";
      jump.title = "在 YouTube 打开片段";
      information.append(jump);
    }
    information.append(element("span", "clip-kind", clip.kind === "question" ? "疑问" : "片段"));
    if (clip.video !== current) information.append(element("span", "clip-title", clip.title || "YouTube 视频"));
    const body = element("div", "clip-main");
    const text = element("div", "clip-words");
    if (clip.memo) text.append(element("p", "memo", clip.memo));
    if (clip.source) text.append(element("p", "clip-source", clip.source));
    if (clip.translated) text.append(element("p", "clip-translation", clip.translated));
    if (!clip.source && !clip.memo) text.append(element("p", "clip-source", clip.image ? "画面 " + clock(clip.at) : "已保存播放时间"));
    body.append(text);
    if (clip.image) {
      body.classList.add("has-photo");
      const preview = element("button", "preview");
      preview.type = "button";
      preview.setAttribute("aria-label", "查看 " + clock(clip.at) + " 截图");
      const image = element("img");
      image.src = clip.image;
      image.alt = "";
      image.loading = "lazy";
      preview.append(image);
      preview.addEventListener("click", () => {
        const large = element("img", "large-frame");
        large.src = clip.image;
        large.alt = "视频截图";
        openDialog("画面 " + clock(clip.at), large);
      });
      body.append(preview);
    }
    const controls = element("div", "clip-links");
    const edit = element("button", "", "写笔记");
    edit.addEventListener("click", () => {
      const editor = element("form", "clip-edit");
      const input = element("textarea");
      input.value = clip.memo;
      input.maxLength = 2400;
      input.required = false;
      input.setAttribute("aria-label", "片段笔记");
      const save = element("button", "primary", "保存笔记");
      save.type = "submit";
      editor.append(input, save);
      editor.addEventListener("submit", async (event) => {
        event.preventDefault();
        save.disabled = true;
        const saved = await actions.edit(clip.id, input.value);
        if (saved) dialog.close();
        save.disabled = false;
      });
      openDialog("片段笔记", editor);
      input.focus();
    });
    controls.append(edit);
    if (clip.kind === "question" && clip.image && !clip.words) {
      const recognize = element("button", "", "识别词汇");
      recognize.title = "将这一张画面发给 DeepSeek 提取英文词汇";
      recognize.addEventListener("click", async () => {
        recognize.disabled = true;
        recognize.textContent = "识别中";
        await actions.words(clip.id);
        recognize.textContent = "识别词汇";
        recognize.disabled = false;
      });
      controls.append(recognize);
    }
    const remove = element("button", "", "删除");
    remove.addEventListener("click", () => {
      confirmDeletion("删除这个回看片段？", "对应的截图和笔记也会一起删除。", "删除片段", () => actions.remove(clip.id));
    });
    controls.append(remove);
    article.append(information, body);
    if (clip.words?.length) {
      const terms = element("ul", "words");
      for (const word of clip.words) terms.append(element("li", "", word.term + " · " + word.zh));
      article.append(terms);
    } else if (clip.words) {
      article.append(element("p", "clip-source", "这张画面没有识别到英文词汇。"));
    }
    article.append(controls);
    return article;
  }

  launcher.addEventListener("click", () => actions.open(true));
  find('[data-act="close"]').addEventListener("click", () => actions.open(false));
  find('[data-act="settings"]').addEventListener("click", actions.settings);
  document.addEventListener("pointerdown", (event) => {
    if (themeMenu.open && !event.composedPath().includes(themeMenu)) themeMenu.open = false;
  }, true);
  themeMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !themeMenu.open) return;
    event.preventDefault();
    event.stopPropagation();
    themeMenu.open = false;
    themeToggle.focus();
  });
  find('[data-act="pin"]').addEventListener("click", () => actions.capture("moment"));
  find('[data-act="question"]').addEventListener("click", () => actions.capture("question"));
  find('[data-act="export"]').addEventListener("click", actions.exportClips);
  clearClips.addEventListener("click", () => {
    const all = clipFilter.value === "all";
    const video = watchId(location.href);
    const heading = all ? "清空全部回看片段？" : "清空当前视频的回看片段？";
    const detail = all ? "所有视频的片段、截图和笔记都会删除。" : "对应的截图和笔记也会一起删除。";
    confirmDeletion(heading, detail, all ? "清空全部" : "清空当前视频", async () => {
      clearingClips = true;
      updateClearButton();
      try {
        await actions.clearClips(all, video);
      } finally {
        clearingClips = false;
        updateClearButton();
      }
    });
  });
  find('[data-act="subtitles"]').addEventListener("click", actions.exportSubtitles);
  find('[data-act="explain"]').addEventListener("click", () => actions.review("explain"));
  find('[data-act="outline"]').addEventListener("click", () => actions.review("outline"));
  find('[data-act="dialog-close"]').addEventListener("click", () => dialog.close());
  search.addEventListener("input", renderCues);
  modeSelect.addEventListener("change", () => actions.mode(modeSelect.value));
  clipFilter.addEventListener("change", () => {
    hasClips = false;
    updateClearButton();
    actions.filter(clipFilter.value === "all");
  });
  follow.addEventListener("click", () => actions.follow(follow.getAttribute("aria-pressed") !== "true"));
  timeline.addEventListener("wheel", () => actions.follow(false), { passive: true });
  play.addEventListener("click", actions.play);
  scrub.addEventListener("input", () => { elapsedLabel.textContent = clock(scrub.valueAsNumber); });
  scrub.addEventListener("change", () => actions.seek(scrub.valueAsNumber));

  return {
    captureNotice,
    show(visible) { host.hidden = !visible; },
    top() { return studio.hidden ? null : studio.getBoundingClientRect().top; },
    setOpen(isOpen) {
      studio.hidden = !isOpen;
      launcher.hidden = isOpen;
      if (!isOpen) themeMenu.open = false;
    },
    setTheme(theme) {
      host.dataset.theme = theme;
      themeSample.dataset.theme = theme;
      setPickerTheme(theme);
    },
    setTitle(value) { title.textContent = value; },
    setState(text, label, callback) {
      hint.textContent = text || "";
      load.textContent = label || "";
      load.hidden = !label;
      load.onclick = callback || null;
      trackState.hidden = !text && !label;
    },
    setTrack(value) {
      track = value;
      search.value = "";
      renderCues();
    },
    setMode(value) {
      modeSelect.value = value;
      studio.dataset.mode = value;
    },
    updateTranslations(values) {
      for (const [id, text] of Object.entries(values)) {
        const row = timeButtons.get(Number(id));
        if (!row) continue;
        row.querySelector(".translation").textContent = text;
        row.classList.add("has-translation");
      }
      if (search.value) renderCues();
    },
    setFollow(enabled) { follow.setAttribute("aria-pressed", String(enabled)); },
    focusCue(id, withFollow) {
      const row = timeButtons.get(id);
      if (selected !== row) {
        selected?.removeAttribute("data-current");
        row?.setAttribute("data-current", "");
        selected = row;
      }
      if (!row || !withFollow || studio.hidden || search.value) return;
      const line = row.getBoundingClientRect();
      const list = timeline.getBoundingClientRect();
      if (line.top < list.top || line.bottom > list.bottom) {
        timeline.scrollTop += line.top - list.top - Math.min(40, timeline.clientHeight / 4);
      }
    },
    setTime(time, total, paused) {
      play.textContent = paused ? "▶" : "Ⅱ";
      play.setAttribute("aria-label", paused ? "播放" : "暂停");
      scrub.disabled = total <= 0;
      if (scrub === shadow.activeElement) return;
      elapsedLabel.textContent = clock(time);
      durationLabel.textContent = total > 0 ? clock(total) : "—";
      scrub.max = Math.max(1, total);
      scrub.value = time;
    },
    setBuffer(text) { bufferLabel.textContent = text; },
    setClips(clips, video) {
      clipCount.textContent = clips.length || "";
      find('[data-act="export"]').disabled = !clips.length;
      hasClips = clips.length > 0;
      updateClearButton();
      clipList.replaceChildren();
      if (!clips.length) {
        clipList.append(element("p", "empty", "看到想重听的内容，按 N 保存，遇到疑问按 B。"));
        return;
      }
      for (const item of clips) clipList.append(buildClip(item, video));
    },
    showResult(name, text) {
      const content = element("p", "answer", text);
      openDialog(name, content);
      return (value) => { if (dialog.open && content.isConnected) content.textContent = value; };
    },
    closeResult() { if (dialog.open) dialog.close(); },
    isConfirming() { return dialog.open && dialog.classList.contains("confirm-dialog"); },
    message(text) {
      clearTimeout(toastTimer);
      toast.textContent = text;
      toast.hidden = !text;
      if (text) toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
    },
    ownsFocus(target) { return target === host || shadow.contains(target); }
  };
}

export function mountPlayer(sheet, toggle) {
  const host = document.createElement("cue-margin-player");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sheet];
  shadow.innerHTML = `<button class="screen-switch" type="button" aria-pressed="false">双语字幕</button>
    <p class="screen-message" role="status" hidden></p>
    <div class="screen-text" aria-label="句标画面字幕" hidden><p class="screen-source" dir="auto"></p><p class="screen-translation"></p></div>`;
  const captureNotice = mountCaptureNotice(shadow);
  const control = shadow.querySelector(".screen-switch");
  const message = shadow.querySelector(".screen-message");
  const caption = shadow.querySelector(".screen-text");
  const source = shadow.querySelector(".screen-source");
  const translation = shadow.querySelector(".screen-translation");
  let parent;
  let timer;
  control.addEventListener("click", toggle);

  return {
    captureNotice,
    setTheme(theme) { host.dataset.theme = theme; },
    attach(node) {
      if (parent === node) return;
      parent?.classList.remove("cue-margin-present", "cue-margin-anchor");
      parent = node;
      if (parent) {
        if (getComputedStyle(parent).position === "static") parent.classList.add("cue-margin-anchor");
        parent.append(host);
      } else {
        host.remove();
      }
    },
    setEnabled(active) {
      control.setAttribute("aria-pressed", String(active));
      control.textContent = active ? "关闭画面字幕" : "双语字幕";
    },
    captionLanguage() {
      if (!parent) return "";
      let response = "";
      const read = (event) => { response = event.detail; };
      parent.addEventListener("cue-margin:caption-language", read, { once: true });
      parent.dispatchEvent(new Event("cue-margin:read-caption-language", { bubbles: true }));
      parent.removeEventListener("cue-margin:caption-language", read);
      return response;
    },
    nativeCaptionText() {
      if (!parent?.querySelector(".ytp-subtitles-button[aria-pressed='true']")) return "";
      const segments = parent.querySelectorAll(".ytp-caption-window-container .ytp-caption-segment");
      return [...segments].map((segment) => segment.textContent.trim()).filter(Boolean).join(" ");
    },
    caption(original, translated, hideNative) {
      if (source.textContent !== original) source.textContent = original;
      if (translation.textContent !== translated) translation.textContent = translated;
      source.hidden = !original;
      translation.hidden = !translated;
      caption.hidden = !original && !translated;
      parent?.classList.toggle("cue-margin-present", hideNative);
    },
    keepAbove(inset) {
      const value = Math.round(inset) + "px";
      if (caption.style.getPropertyValue("--desk-clearance") !== value) {
        caption.style.setProperty("--desk-clearance", value);
      }
    },
    message(text, count = 3800) {
      clearTimeout(timer);
      message.textContent = text;
      message.hidden = !text;
      if (text && count) timer = setTimeout(() => { message.hidden = true; }, count);
    }
  };
}
