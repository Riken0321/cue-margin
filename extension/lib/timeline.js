import { subtitleCues } from "./subtitle-segmentation.js";

export function isVideoId(value) {
  return typeof value === "string" && /^[\w-]{11}$/u.test(value);
}

export const defaultCaptionLanguage = "en";
export const cueLayoutVersion = 1;

export function captionLanguage(value) {
  if (typeof value !== "string" || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/iu.test(value)) return "";
  try {
    return Intl.getCanonicalLocales(value)[0] || "";
  } catch {
    return "";
  }
}

export function matchesCaptionLanguage(actual, preferred) {
  const returned = captionLanguage(actual);
  return !!returned && (returned === preferred || returned.startsWith(preferred + "-") || preferred.startsWith(returned + "-"));
}

export function watchId(address) {
  try {
    const url = new URL(address);
    const id = url.searchParams.get("v");
    return url.origin === "https://www.youtube.com" && url.pathname === "/watch" && isVideoId(id)
      ? id
      : null;
  } catch {
    return null;
  }
}

export function watchLink(id, milliseconds = 0) {
  const url = new URL("https://www.youtube.com/watch");
  url.searchParams.set("v", id);
  if (milliseconds >= 1000) url.searchParams.set("t", Math.floor(milliseconds / 1000) + "s");
  return url.href;
}

export function clock(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const digits = (value) => String(value).padStart(2, "0");
  return (hours ? digits(hours) + ":" : "") + digits(minutes) + ":" + digits(total % 60);
}

export function buildTrack(payload) {
  const chunks = Array.isArray(payload?.content) ? payload.content : [];
  const pieces = chunks
    .filter((entry) => typeof entry?.offset === "number" && Number.isFinite(entry.offset) &&
      entry.offset >= 0 && typeof entry.text === "string")
    .map(({ text, offset, duration }) => ({
      text: text.replace(/\s+/gu, " ").trim(),
      start: Math.round(offset),
      duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0
    }))
    .filter((piece) => piece.text)
    .sort((first, second) => first.start - second.start);

  const lines = [];
  for (const piece of pieces) {
    const preceding = lines.at(-1);
    if (preceding?.start === piece.start) {
      if (piece.text !== preceding.text) preceding.text += " " + piece.text;
      preceding.duration = Math.max(preceding.duration, piece.duration);
    } else {
      lines.push(piece);
    }
  }
  const language = typeof payload?.lang === "string" ? payload.lang.toLowerCase() : "";
  const timedLines = lines.map(({ text, start, duration }, index) => ({
    start,
    end: Math.min(start + (duration || 3200), lines[index + 1]?.start ?? Infinity),
    text
  }));
  return {
    language,
    cueLayout: cueLayoutVersion,
    cues: subtitleCues(timedLines, captionLanguage(language) || defaultCaptionLanguage)
  };
}

export function refreshCueLayout(track) {
  if (!track?.cues?.length || track.cueLayout === cueLayoutVersion) return track;
  const { cues, cueLayout } = buildTrack({
    lang: track.language,
    content: track.cues.map(({ start, end, text }) => ({ offset: start, duration: end - start, text }))
  });
  const keyFor = ({ start, text }) => JSON.stringify([start, text]);
  const previous = new Map(track.cues.map((cue) => [keyFor(cue), track.translated?.[cue.id]]));
  const translated = {};
  for (const cue of cues) {
    const saved = previous.get(keyFor(cue));
    if (saved) translated[cue.id] = saved;
  }
  return { ...track, cues, cueLayout, translated, revision: crypto.randomUUID() };
}

export function cueBefore(cues, time) {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (cues[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export function playingCue(cues, time) {
  const before = cueBefore(cues, time);
  const cue = cues[before];
  return cue && cue.end > time ? cue : null;
}

export function upcomingCues(cues, from, through) {
  const before = cueBefore(cues, from);
  const first = cues[before]?.end > from ? before : before + 1;
  const result = [];
  for (let index = first; index < cues.length && cues[index].start < through; index += 1) {
    result.push(cues[index]);
  }
  return result;
}

export function validatedLead(seconds) {
  return Number.isFinite(seconds) ? Math.max(15, Math.min(90, Math.round(seconds))) : 30;
}

export function bufferTarget(baseSeconds, playbackRate, measuredLatency) {
  const base = validatedLead(baseSeconds);
  const speed = Math.max(1, Number(playbackRate) || 1);
  const estimate = Math.max(base * 1000, 12000 + 2.5 * (measuredLatency || 0)) * speed;
  return Math.min(90000, Math.ceil(estimate / 5000) * 5000);
}

export function refillBatch(cues, translated, pending, from, through) {
  const batch = [];
  let characters = 0;
  for (const cue of upcomingCues(cues, from, through)) {
    if (translated[cue.id] || pending.has(cue.id)) continue;
    if (batch.length && (batch.length >= 16 || characters + cue.text.length > 3000)) break;
    batch.push(cue.id);
    characters += cue.text.length;
  }
  return batch;
}
