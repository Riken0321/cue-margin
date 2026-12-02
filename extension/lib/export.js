import { archiveParts } from "./zip-file.js";
import { clock, watchLink } from "./timeline.js";

function safeMarkdown(text) {
  return String(text || "").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\\`*_[\]#!]/gu, "\\$&");
}

function imageFile(url) {
  const match = /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=]+)$/u.exec(url || "");
  if (!match) return null;
  const bytes = Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0));
  return { extension: match[1] === "jpeg" ? "jpg" : match[1], bytes };
}

export function notesZip(clips) {
  const lines = ["# 句标的回看片段"];
  const files = [];
  clips.forEach((clip, index) => {
    lines.push("", "## " + safeMarkdown(clip.title || "YouTube 视频"),
      "", "[" + clock(clip.rewind) + " 回看](" + watchLink(clip.video, clip.rewind) + ") · " + (clip.kind === "question" ? "疑问" : "片段"));
    if (clip.memo) lines.push("", safeMarkdown(clip.memo));
    if (clip.source) lines.push("", "> " + safeMarkdown(clip.source));
    if (clip.translated) lines.push("", safeMarkdown(clip.translated));
    const image = imageFile(clip.image);
    if (image) {
      const name = "frames/" + String(index + 1).padStart(3, "0") + "." + image.extension;
      lines.push("", "![画面 " + clock(clip.at) + "](" + name + ")");
      files.push([name, image.bytes]);
    }
    for (const { term, zh } of clip.words || []) lines.push("- " + safeMarkdown(term + " · " + zh));
  });
  return new Blob(archiveParts([["clips.md", lines.join("\n") + "\n"], ...files]), { type: "application/zip" });
}

function srtTime(milliseconds) {
  milliseconds = Math.round(milliseconds);
  const base = clock(milliseconds);
  return (base.length === 5 ? "00:" + base : base) + "," + String(milliseconds % 1000).padStart(3, "0");
}

export function subtitleFile(track, mode) {
  const lines = track.cues.map((cue) => {
    const zh = track.translated[cue.id];
    const text = mode === "original" || !zh ? cue.text : mode === "zh" ? zh : cue.text + "\n" + zh;
    return [cue.id + 1, srtTime(cue.start) + " --> " + srtTime(cue.end), text].join("\n");
  });
  return new Blob(["\ufeff", lines.join("\n\n"), "\n"], { type: "text/plain;charset=utf-8" });
}

export function offerDownload(blob, filename) {
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 15000);
}
