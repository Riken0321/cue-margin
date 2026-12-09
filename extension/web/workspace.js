(() => {
  if (document.contentType === "application/pdf" ||
      (document.body?.children.length === 1 && document.body.firstElementChild.matches('embed[type="application/pdf"]'))) {
    return "pdf";
  }
  if (globalThis.cueMarginWebMounted) return "ready";
  globalThis.cueMarginWebMounted = true;

  const { capture, read, rect, split } = globalThis.cueMarginWebBlocks;
  const initialStatus = "选好范围后启动翻译。";
  let host;
  let panel;
  let scope;
  let startButton;
  let restoreButton;
  let collapseButton;
  let status;
  let confirmationDialog;
  let confirmation;
  let remembered;
  let usingPanel = false;
  let current;
  let timer;
  const translations = new WeakSet();

  function pageUrl() {
    const url = new URL(location.href);
    url.hash = "";
    return url.href;
  }

  async function send(action, fields = {}) {
    let response;
    try {
      response = await chrome.runtime.sendMessage({ action, ...fields });
    } catch {
      throw new Error("句标连接已断开，请刷新网页后重新打开工作台。");
    }
    if (!response?.ok) throw new Error(response?.error || "句标没有返回结果。");
    return response.value;
  }

  function setStatus(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
    scope.disabled = Boolean(current);
    startButton.disabled = Boolean(current && !current.error);
    startButton.textContent = current?.error ? "继续翻译" : "启动翻译";
    restoreButton.disabled = !current;
  }

  function activeSelection() {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0).cloneRange();
    const text = range.toString();
    if (!document.body?.contains(range.commonAncestorContainer) || !text.trim()) return null;
    return { range, text, url: pageUrl() };
  }

  function rememberSelection() {
    const selection = activeSelection();
    if (selection || (!usingPanel && document.hasFocus())) remembered = selection;
  }

  function selectionIsCurrent(selection) {
    return selection?.url === pageUrl() && !selection.range.collapsed &&
      selection.range.commonAncestorContainer.isConnected && selection.range.toString() === selection.text;
  }

  function selectedInput() {
    const field = document.activeElement;
    return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
      field.selectionEnd > field.selectionStart;
  }

  function stop(text) {
    const state = current;
    current = null;
    clearTimeout(timer);
    timer = null;
    observer.disconnect();
    if (state) {
      for (const record of state.records.values()) record.marker?.remove();
      if (state.id) void send("web.stop", { job: state.id }).catch(() => {});
    }
    if (text) setStatus(text);
  }

  function isCurrent(state) {
    if (current !== state) return false;
    if (state.url !== pageUrl() || !state.root.isConnected) {
      remembered = null;
      scope.value = "page";
      stop("网页内容已切换，请重新启动翻译。");
      return false;
    }
    return true;
  }

  function paint(record) {
    if (!record.chunks.every(({ translation }) => translation) || record.marker?.isConnected) return;
    const marker = document.createElement("span");
    translations.add(marker);
    marker.dataset.cueMarginWebTranslation = "";
    marker.lang = "zh-Hans";
    marker.translate = false;
    marker.dir = "auto";
    marker.textContent = record.chunks.map(({ translation }) => translation).join(" ");
    record.anchor.after(marker);
    record.marker = marker;
  }

  function reconcile(state, blocks) {
    if (state.selected && !blocks) {
      for (const record of state.records.values()) {
        if (record.anchor.parentNode !== record.owner || record.texts.some((node, i) =>
          !record.owner.contains(node) || node.data !== record.snapshot[i])) {
          remembered = null;
          stop("选区内容已变化，请重新选中文字。");
          return;
        }
      }
      return;
    }
    const previous = state.records;
    state.records = new Map();
    for (const block of blocks ?? read(state.root)) {
      const saved = previous.get(block.anchor);
      if (saved?.text === block.text && saved.owner === block.owner) {
        saved.texts = block.texts;
        state.records.set(block.anchor, saved);
        previous.delete(block.anchor);
        paint(saved);
      } else {
        state.records.set(block.anchor, {
          ...block,
          snapshot: state.selected ? block.texts.map((node) => node.data) : null,
          chunks: split(block.text).map((text) => ({ id: state.nextId++, text, translation: "" }))
        });
      }
    }
    for (const record of previous.values()) record.marker?.remove();
  }

  function nextBatch(state) {
    const available = [...state.records.values()].filter((record) =>
      record.chunks.some(({ translation }) => !translation));
    let ordered = available;
    if (!state.selected) {
      const height = window.innerHeight;
      ordered = available.map((record) => {
        const box = rect(record);
        return { record, distance: Math.max(0, box.top - height, -box.bottom) };
      }).filter(({ distance }) => distance <= height * 0.75)
        .sort((a, b) => a.distance - b.distance)
        .map(({ record }) => record);
      if (!ordered.length && !state.sent) ordered = available.slice(0, 3);
    }

    const batch = [];
    let length = 0;
    for (const record of ordered) {
      for (const chunk of record.chunks) {
        if (chunk.translation) continue;
        length += chunk.text.length;
        if (batch.length >= 8 || length > 3200) return batch;
        batch.push({ record, chunk });
      }
    }
    return batch;
  }

  function describe(state) {
    const count = [...state.records.values()].filter((record) => record.marker?.isConnected).length;
    if (state.selected) return "选区已翻译 " + count + " 段。";
    if (!state.records.size) return "正在等待正文内容。";
    if (!count) return "滚动到正文附近可继续翻译。";
    return "已翻译 " + count + " 段。滚动可继续。";
  }

  function sync(state) {
    if (state.dirty) {
      state.dirty = false;
      reconcile(state);
    }
    return isCurrent(state);
  }

  function schedule() {
    if (!current?.id || current.busy || current.error || timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (current) void pump(current);
    }, 60);
  }

  async function pump(state) {
    if (!isCurrent(state) || !sync(state)) return;
    const batch = nextBatch(state);
    if (!batch.length) {
      setStatus(describe(state));
      return;
    }
    state.sent = true;
    state.busy = true;
    setStatus("正在翻译…");
    try {
      const rows = batch.map(({ chunk: { id, text } }) => ({ id, text }));
      const result = await send("web.translate", { job: state.id, url: state.url, rows });
      if (!isCurrent(state) || !sync(state)) return;
      for (const { record, chunk } of batch) {
        if (state.records.get(record.anchor) === record) chunk.translation = result[chunk.id];
      }
      for (const { record } of batch) {
        if (state.records.get(record.anchor) === record) paint(record);
      }
    } catch (error) {
      if (isCurrent(state)) {
        state.error = true;
        setStatus(error.message, true);
      }
    } finally {
      state.busy = false;
      if (current === state) schedule();
    }
  }

  function start() {
    if (current && isCurrent(current)) {
      if (current.error) {
        current.error = false;
        setStatus("正在重新连接…");
        schedule();
      }
      return;
    }
    const selected = scope.value === "selection";
    if (selected && !selectionIsCurrent(remembered)) {
      setStatus("请先在网页上选中文字。", true);
      return;
    }
    return begin(capture(selected ? remembered.range : null), selected);
  }

  async function begin({ root, blocks }, selected) {
    if (!blocks.length) {
      setStatus(selected ? "选区没有可翻译的正文。" : "没有找到可翻译的网页正文。", true);
      return;
    }
    stop();
    scope.value = selected ? "selection" : "page";
    const state = { url: pageUrl(), root, selected, records: new Map(), nextId: 1 };
    current = state;
    reconcile(state, blocks);
    observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "inert", "aria-hidden", "contenteditable", "translate", "open"]
    });
    setStatus("正在准备翻译…");
    try {
      state.id = await send("web.start", { url: state.url });
      if (!isCurrent(state)) {
        void send("web.stop", { job: state.id }).catch(() => {});
        return;
      }
      schedule();
    } catch (error) {
      if (isCurrent(state)) {
        stop();
        setStatus(error.message, true);
      }
    }
  }

  function closeConfirmation() {
    const request = confirmation;
    confirmation = null;
    if (confirmationDialog?.open) confirmationDialog.close();
    return request;
  }

  function confirmPage() {
    const request = closeConfirmation();
    if (!request) return;
    const contents = capture();
    if (request.url !== pageUrl() || request.root !== contents.root || !request.root?.isConnected) {
      setStatus("网页内容已切换，请重新启动翻译。");
      return;
    }
    if (current?.root === contents.root && !current.selected && isCurrent(current)) {
      void start();
      return;
    }
    void begin(contents, false);
  }

  function translateShortcut(url, selection, inInput) {
    if (url !== pageUrl() || confirmationDialog.open) return;
    if (inInput) {
      setStatus("输入框中的选区不参与网页翻译。", true);
      return;
    }
    if (!selection) {
      confirmation = { url, root: capture().root };
      confirmationDialog.showModal();
      return;
    }
    if (current) isCurrent(current);
    if (!selectionIsCurrent(selection)) {
      setStatus("选区内容已变化，请重新选中文字。", true);
      return;
    }
    const contents = capture(selection.range);
    if (current?.selected && current.records.size === contents.blocks.length &&
        contents.blocks.every(({ anchor, text }) => current.records.get(anchor)?.text === text)) {
      void start();
      return;
    }
    remembered = selection;
    void begin(contents, true);
  }

  const observer = new MutationObserver((changes) => {
    if (!current || !isCurrent(current)) return;
    const pageChange = changes.some((change) => {
      const target = change.target;
      const affectsRoot = current.root.contains(target) ||
        (change.type === "attributes" && target.contains(current.root));
      if (!affectsRoot || translations.has(target)) return false;
      const nodes = [...change.addedNodes, ...change.removedNodes];
      return !nodes.length || nodes.some((node) => node !== host && !translations.has(node));
    });
    if (pageChange) {
      current.dirty = true;
      schedule();
    }
  });

  function checkNavigation() {
    if (confirmation && (confirmation.url !== pageUrl() || !confirmation.root?.isConnected)) {
      closeConfirmation();
      setStatus("网页内容已切换，请重新启动翻译。");
    }
    if (current) isCurrent(current);
    else if (remembered && (remembered.url !== pageUrl() ||
        !remembered.range.commonAncestorContainer.isConnected)) remembered = null;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, className, click) {
    const node = element("button", className, text);
    node.type = "button";
    node.addEventListener("click", (event) => { if (event.isTrusted) click(); });
    return node;
  }

  function expand(expanded) {
    panel.hidden = !expanded;
    collapseButton.textContent = expanded ? "收起" : "句标 · 网页翻译";
    collapseButton.setAttribute("aria-expanded", String(expanded));
    collapseButton.classList.toggle("launcher", !expanded);
  }

  function mount(css) {
    host = element("cue-margin-web");
    host.lang = "zh-Hans";
    const shadow = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];

    const frame = element("aside", "sheet");
    frame.setAttribute("aria-label", "句标网页工作台");
    const heading = element("header", "heading");
    const title = element("strong", "title", "句标");
    title.setAttribute("aria-hidden", "true");
    collapseButton = button("收起", "collapse", () => expand(panel.hidden));
    collapseButton.setAttribute("aria-controls", "web-controls");
    heading.append(title, collapseButton);

    panel = element("div", "controls");
    panel.id = "web-controls";
    const actions = element("div", "actions");
    scope = element("select", "scope");
    scope.setAttribute("aria-label", "翻译范围");
    for (const [value, label] of [["page", "网页正文"], ["selection", "当前选区"]]) {
      const option = element("option", "", label);
      option.value = value;
      scope.append(option);
    }
    startButton = button("启动翻译", "start", () => { void start(); });
    restoreButton = button("恢复原文", "", () => stop("已恢复原文。"));
    actions.append(scope, startButton, restoreButton);
    const footer = element("div", "footer");
    status = element("p", "status");
    status.setAttribute("role", "status");
    const settings = button("设置", "settings", () => {
      void send("web.settings").catch((error) => setStatus(error.message, true));
    });
    footer.append(status, settings);
    panel.append(actions, footer);
    frame.append(heading, panel);

    confirmationDialog = element("dialog", "sheet confirmation");
    confirmationDialog.setAttribute("aria-labelledby", "web-confirm-title");
    const confirmTitle = element("h2", "title", "翻译这页正文？");
    confirmTitle.id = "web-confirm-title";
    const confirmActions = element("div", "actions");
    const cancel = button("取消", "", closeConfirmation);
    cancel.autofocus = true;
    confirmActions.append(cancel, button("翻译全文", "start", confirmPage));
    confirmationDialog.append(confirmTitle, confirmActions);
    confirmationDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeConfirmation();
    });

    shadow.append(frame, confirmationDialog);
    document.documentElement.append(host);
    setStatus(initialStatus);
  }

  document.addEventListener("pointerdown", (event) => {
    usingPanel = event.composedPath().includes(host);
    if (usingPanel) rememberSelection();
    else remembered = null;
  }, true);
  document.addEventListener("selectionchange", rememberSelection);
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  window.addEventListener("popstate", checkNavigation);
  window.navigation?.addEventListener("currententrychange", checkNavigation);
  window.addEventListener("pagehide", () => {
    closeConfirmation();
    stop();
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message.action === "web.open") {
      const shortcut = typeof message.shortcutUrl === "string";
      const selection = shortcut ? activeSelection() : null;
      const inInput = shortcut && selectedInput();
      if (!shortcut) rememberSelection();
      if (!host) mount(message.css);
      if (!host.isConnected) document.documentElement.append(host);
      host.dataset.theme = message.theme;
      expand(true);
      respond(true);
      if (shortcut) translateShortcut(message.shortcutUrl, selection, inInput);
    } else if (message.action === "web.theme" && host) {
      host.dataset.theme = message.theme;
    }
  });
  rememberSelection();
  return "ready";
})();
