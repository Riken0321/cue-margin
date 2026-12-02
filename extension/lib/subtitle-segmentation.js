const pause = 750;
const maxDuration = 6400;
const sentenceEnd = /[.!?。！？؟][\p{Pe}\p{Pf}"']*$/u;
const phraseEnd = /[,;:，、；：—]\s*$/u;
const englishConnective = /^(?:and|but|because|so|then|while)\b/iu;
const unspacedScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

function separator(left, right) {
  if (!left || /^[.,!?;:%…。，？！、：；\p{Pe}\p{Pf}\p{M}]/u.test(right)) return "";
  if (/[\p{Ps}\p{Pi}]$/u.test(left)) return "";
  if (unspacedScript.test(right[0]) && (unspacedScript.test(left.at(-1)) || /[。，？！、：；]$/u.test(left))) return "";
  return " ";
}

function timeAt({ start, end }, offset, length) {
  return start + (end - start) * (offset / length);
}

function speakerRuns(lines) {
  const runs = [];
  let run;
  let speakerChange = false;
  for (const line of lines) {
    const parts = line.text.split(/(?:>>|&gt;&gt;)/giu).map((part) => part.trim());
    const length = parts.reduce((total, part) => total + part.length, 0);
    let offset = 0;
    for (const [index, text] of parts.entries()) {
      if (index > 0) speakerChange = true;
      if (!text) continue;
      const start = timeAt(line, offset, length);
      offset += text.length;
      const end = timeAt(line, offset, length);
      if (!run || speakerChange || start - run.at(-1).end >= pause) {
        run = [];
        runs.push(run);
      }
      run.push({ start, end, text });
      speakerChange = false;
    }
  }
  return runs;
}

function textTimeline(run) {
  let text = "";
  const spans = run.map((part) => {
    text += separator(text, part.text);
    const from = text.length;
    text += part.text;
    return { from, to: text.length, start: part.start, end: part.end };
  });
  return { text, spans };
}

function spanAt(spans, character) {
  let low = 0;
  let high = spans.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (spans[middle].from <= character) low = middle;
    else high = middle - 1;
  }
  return spans[low];
}

function timedCue(timeline, from, to) {
  const { spans } = timeline;
  const leadingTrimmed = timeline.text.slice(from, to).trimStart();
  const text = leadingTrimmed.trimEnd();
  const first = to - leadingTrimmed.length;
  const startSpan = spanAt(spans, first);
  const endSpan = spanAt(spans, first + text.length - 1);
  return {
    text,
    start: timeAt(startSpan, first - startSpan.from, startSpan.to - startSpan.from),
    end: timeAt(endSpan, Math.min(to, endSpan.to) - endSpan.from, endSpan.to - endSpan.from)
  };
}

function fits(cue, maxLength) {
  return cue.text.length <= maxLength && cue.end - cue.start <= maxDuration;
}

function splitLongSentence(timeline, segment, from, words, maxLength, preferEnglishConnectives) {
  const cuts = [from];
  for (const { index, isWordLike } of words.segment(segment)) {
    if (index > 0 && isWordLike) cuts.push(from + index);
  }
  const to = from + segment.length;
  cuts.push(to);
  const last = cuts.length - 1;
  const blocks = [];
  for (let first = 0; first < last;) {
    if (to - cuts[first] <= maxLength) {
      const remaining = timedCue(timeline, cuts[first], to);
      if (fits(remaining, maxLength)) {
        blocks.push(remaining);
        break;
      }
    }

    let furthest = first + 1;
    let clauseBoundary = 0;
    let connectiveBoundary = 0;
    // Keep a readable tail and prefer a clause boundary when it is near the limit.
    const tailWords = Math.min(5, Math.floor((last - first) / 2));
    const lastCut = Math.min(last - 1, last - tailWords);
    for (let next = first + 1; next <= lastCut; next += 1) {
      const candidate = timedCue(timeline, cuts[first], cuts[next]);
      if (!fits(candidate, maxLength)) break;
      furthest = next;
      if (candidate.text.length < maxLength * 0.55 && candidate.end - candidate.start < maxDuration * 0.55) continue;
      if (phraseEnd.test(candidate.text)) clauseBoundary = next;
      else if (preferEnglishConnectives && englishConnective.test(timeline.text.slice(cuts[next], cuts[next + 1]))) {
        connectiveBoundary = next;
      }
    }
    const next = clauseBoundary || connectiveBoundary || furthest;
    blocks.push(timedCue(timeline, cuts[first], cuts[next]));
    first = next;
  }
  return blocks;
}

export function subtitleCues(lines, language) {
  const sentences = new Intl.Segmenter(language, { granularity: "sentence" });
  const words = new Intl.Segmenter(language, { granularity: "word" });
  const maxLength = /^(?:ja|zh|yue)(?:-|$)/u.test(language) ? 50 : 112;
  const preferEnglishConnectives = /^en(?:-|$)/u.test(language);
  const cues = [];
  for (const run of speakerRuns(lines)) {
    const timeline = textTimeline(run);
    let preceding = null;
    for (const { segment, index } of sentences.segment(timeline.text)) {
      if (!segment.trim()) continue;
      const cue = timedCue(timeline, index, index + segment.length);
      if (!fits(cue, maxLength)) {
        cues.push(...splitLongSentence(timeline, segment, index, words, maxLength, preferEnglishConnectives));
        preceding = null;
        continue;
      }

      const complete = sentenceEnd.test(cue.text);
      if (complete && preceding && cue.start - preceding.end < 80) {
        const combined = {
          text: preceding.text + separator(preceding.text, cue.text) + cue.text,
          start: preceding.start,
          end: cue.end
        };
        if (fits(combined, maxLength)) {
          Object.assign(preceding, combined);
          continue;
        }
      }
      cues.push(cue);
      preceding = complete ? cue : null;
    }
  }
  return cues.map((cue, id) => ({ ...cue, id }));
}
