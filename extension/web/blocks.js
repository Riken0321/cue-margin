(() => {
  if (globalThis.cueMarginWebBlocks) return;

  const skipped = [
    "cue-margin-web", "[data-cue-margin-web-translation]", "nav", "aside", "header", "footer",
    "h1", "h2", "h3", "h4", "h5", "h6", "pre", "code", "kbd", "samp",
    "script", "style", "noscript", "template", "iframe", "canvas", "svg", "math",
    "form", "label", "input", "textarea", "select", "button", "dialog", "[contenteditable]:not([contenteditable='false'])",
    "[role='navigation']", "[role='banner']", "[role='complementary']", "[role='contentinfo']",
    "[role='tablist']", "[role='menu']", "[role='dialog']", "[role='textbox']",
    "[hidden]", "[inert]", "[aria-hidden='true']", "[translate='no']"
  ].join(",");
  const paragraphs = "p,li,blockquote,dt,dd,figcaption,td,th,[role='paragraph'],[role='listitem']";
  const blockChildren = "br,p,div,ul,ol,blockquote,section,article,table";
  const word = /[\p{L}\p{N}]/u;

  function visible(element, style = getComputedStyle(element)) {
    return !element.matches(skipped) && style.display !== "none" &&
      style.visibility !== "hidden" && style.visibility !== "collapse" &&
      style.contentVisibility !== "hidden" && style.opacity !== "0";
  }

  function read(root, selection) {
    const blocks = [];

    function visit(owner) {
      if (selection && !selection.intersectsNode(owner)) return;
      let parts = [];
      let texts = [];
      let anchor;
      let breaks = 0;

      function flush() {
        const text = parts.join("").replace(/\s+/gu, " ").trim();
        const meaningful = selection || owner.matches(paragraphs) ||
          (text.length >= 8 && texts.some((node) => word.test(node.data) && !node.parentElement.closest("a")));
        if (anchor && word.test(text) && meaningful) blocks.push({ anchor, owner, texts, text });
        parts = [];
        texts = [];
        anchor = null;
        breaks = 0;
      }

      function appendText(node, at) {
        if (selection && !selection.intersectsNode(node)) return;
        const from = selection?.startContainer === node ? selection.startOffset : 0;
        const to = selection?.endContainer === node ? selection.endOffset : node.length;
        const text = node.data.slice(from, to);
        if (!text.trim()) {
          if (parts.length && text) parts.push(" ");
          return;
        }
        if (breaks === 1) parts.push(" ");
        breaks = 0;
        parts.push(text);
        texts.push(node);
        anchor = at;
      }

      function inline(node, at) {
        if (node.nodeType === Node.TEXT_NODE) appendText(node, at);
        else if (node instanceof HTMLElement && visible(node)) {
          for (const child of node.childNodes) inline(child, at);
        }
      }

      for (const child of owner.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          appendText(child, child);
          continue;
        }
        if (!(child instanceof HTMLElement)) continue;
        const style = getComputedStyle(child);
        if (!visible(child, style)) continue;
        if (child.tagName === "BR") {
          breaks += 1;
          if (breaks === 2) flush();
          continue;
        }
        if (child.matches(paragraphs) || !style.display.startsWith("inline") || child.querySelector(blockChildren)) {
          flush();
          if (!child.matches("a")) visit(child);
        } else {
          for (const node of child.childNodes) inline(node, child);
        }
      }
      flush();
    }

    visit(root);
    return blocks;
  }

  function capture(selection) {
    const body = document.body;
    if (!body) return { root: null, blocks: [] };
    if (selection) return { root: body, blocks: read(body, selection) };
    const main = [...document.querySelectorAll("main,[role='main']")]
      .find((element) => !element.closest(skipped) && visible(element));
    const scope = main ?? body;
    const articles = [...scope.querySelectorAll("article")]
      .filter((element) => !element.parentElement.closest("article") && !element.closest(skipped) && visible(element));
    const choices = new Set([articles.length === 1 ? articles[0] : scope, scope, body]);
    for (const root of choices) {
      const blocks = read(root);
      if (blocks.length) return { root, blocks };
    }
    return { root: body, blocks: [] };
  }

  function rect(block) {
    const range = document.createRange();
    range.setStartBefore(block.texts[0]);
    range.setEndAfter(block.texts.at(-1));
    return range.getBoundingClientRect();
  }

  function split(text) {
    const chunks = [];
    while (text.length > 800) {
      let end = 800;
      const best = text.slice(0, end).match(/[\s。！？.!?](?=[^\s。！？.!?]*$)/u);
      if (best?.index > 400) end = best.index + 1;
      if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end -= 1;
      chunks.push(text.slice(0, end).trim());
      text = text.slice(end).trimStart();
    }
    chunks.push(text);
    return chunks;
  }

  globalThis.cueMarginWebBlocks = { capture, read, rect, split };
})();
