const prefix = "cueMargin.webTab.";
const workspaceFiles = ["web/blocks.js", "web/workspace.js"];

function pageUrl(value) {
  if (!/^https?:\/\//iu.test(value ?? "")) return null;
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

function unavailableReason(url = "") {
  if (!url) return "restricted";
  if (/^(chrome|edge|about|devtools|chrome-extension|edge-extension):/iu.test(url)) return "browser";
  if (/^file:/iu.test(url)) return "file";
  if (/^https:\/\/(chromewebstore\.google\.com\/|chrome\.google\.com\/webstore\b|microsoftedge\.microsoft\.com\/addons\b)/iu.test(url)) {
    return "store";
  }
  return "page";
}

function showUnavailable(reason) {
  return chrome.tabs.create({ url: chrome.runtime.getURL("web/unavailable.html") + "?reason=" + reason });
}

function checkedRows(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 8 ||
      input.some((row) => !Number.isSafeInteger(row?.id) || row.id < 1 ||
        typeof row.text !== "string" || !row.text.trim() || row.text.length > 800) ||
      new Set(input.map(({ id }) => id)).size !== input.length ||
      input.reduce((total, { text }) => total + text.length, 0) > 3200) {
    throw new Error("网页翻译批次无效。");
  }
  return input.map(({ id, text }) => ({ id, text }));
}

export function createWebActions({ readTheme, translationKey, translate }) {
  const operations = new Map();
  const pending = new Map();
  let stylesheet;

  function serialize(tabId, operation) {
    const next = (operations.get(tabId) ?? Promise.resolve()).then(operation, operation);
    operations.set(tabId, next);
    return next.finally(() => {
      if (operations.get(tabId) === next) operations.delete(tabId);
    });
  }

  async function session(tabId) {
    return (await chrome.storage.session.get(prefix + tabId))[prefix + tabId];
  }

  function save(tabId, value) {
    return chrome.storage.session.set({ [prefix + tabId]: value });
  }

  function cancel(tabId) {
    pending.get(tabId)?.controller.abort();
    pending.delete(tabId);
  }

  function getStyles() {
    stylesheet ??= Promise.all(["lib/theme.css", "web/workspace.css"].map(async (file) => {
      const response = await fetch(chrome.runtime.getURL(file));
      if (!response.ok) throw new Error("无法读取句标工作台样式。");
      return response.text();
    })).then((styles) => styles.join("\n")).catch((error) => {
      stylesheet = null;
      throw error;
    });
    return stylesheet;
  }

  async function open(tab, { shortcut = false } = {}) {
    const tabId = tab?.id;
    const url = pageUrl(tab?.url);
    if (!Number.isInteger(tabId) || !url) return showUnavailable(unavailableReason(tab?.url));

    return serialize(tabId, async () => {
      try {
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          files: workspaceFiles,
          world: "ISOLATED"
        });
        if (injection?.result === "pdf") return showUnavailable("pdf");
        const documentId = injection?.documentId;
        if (!documentId) throw new Error("当前页面没有可用的主文档。");

        const grant = await session(tabId);
        if (grant?.documentId !== documentId) {
          cancel(tabId);
          await chrome.scripting.insertCSS({
            target: { tabId, documentIds: [documentId] },
            files: ["web/translation.css"]
          });
          await save(tabId, { documentId, origin: new URL(tab.url).origin, job: null });
        }

        const [theme, css] = await Promise.all([readTheme(), getStyles()]);
        const opened = await chrome.tabs.sendMessage(tabId, {
          action: "web.open", theme, css, shortcutUrl: shortcut ? url : null
        }, { documentId });
        if (!opened) throw new Error("网页工作台没有响应。");
      } catch (error) {
        console.warn("句标网页工作台注入失败。", error.message);
        await showUnavailable(unavailableReason(tab.url));
      }
    });
  }

  async function act(message, sender) {
    const tabId = sender.tab?.id;
    const senderUrl = pageUrl(sender.url);
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
        !Number.isInteger(tabId) || !sender.documentId || !senderUrl) {
      throw new Error("请从当前网页的句标工作台启动翻译。");
    }

    const answer = await serialize(tabId, async () => {
      const grant = await session(tabId);
      if (grant?.documentId !== sender.documentId || grant.origin !== new URL(senderUrl).origin) {
        throw new Error("请重新点击浏览器工具栏上的句标图标。");
      }
      if (message.action === "web.settings") {
        await chrome.runtime.openOptionsPage();
        return { value: null };
      }
      if (message.action === "web.stop") {
        if (grant.job?.id === message.job) {
          cancel(tabId);
          await save(tabId, { ...grant, job: null });
        }
        return { value: null };
      }
      if (message.action !== "web.start" && message.action !== "web.translate") {
        throw new Error("句标没有这项操作。");
      }
      const url = pageUrl(message.url);
      const key = await translationKey();
      if (!url || pageUrl((await chrome.tabs.get(tabId)).url) !== url || new URL(url).origin !== grant.origin) {
        throw new Error("网页已切换，请在当前页面重新启动翻译。");
      }
      if (message.action === "web.start") {
        const id = crypto.randomUUID();
        cancel(tabId);
        await save(tabId, { ...grant, job: { id, url } });
        return { value: id };
      }
      if (grant.job?.id !== message.job || grant.job.url !== url || pending.has(tabId)) {
        throw new Error("当前网页翻译任务已结束，请重新启动。");
      }
      const rows = checkedRows(message.rows);
      const controller = new AbortController();
      const request = { controller, url };
      pending.set(tabId, request);
      const work = translate(key, rows, controller.signal).finally(() => {
        if (pending.get(tabId) === request) pending.delete(tabId);
      });
      return { work };
    });
    return answer.work ?? answer.value;
  }

  chrome.tabs.onUpdated.addListener((tabId, changes) => {
    const request = pending.get(tabId);
    if (request && changes.url && pageUrl(changes.url) !== request.url) cancel(tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    cancel(tabId);
    void serialize(tabId, () => chrome.storage.session.remove(prefix + tabId)).catch(() => {});
  });

  async function updateTheme(theme) {
    const sessions = await chrome.storage.session.get();
    await Promise.allSettled(Object.entries(sessions).filter(([key]) => key.startsWith(prefix))
      .map(([key, { documentId }]) => chrome.tabs.sendMessage(
        Number(key.slice(prefix.length)), { action: "web.theme", theme }, { documentId }
      )));
  }

  return { open, act, updateTheme };
}
