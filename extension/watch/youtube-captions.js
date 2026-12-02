// The YouTube player exposes its selection in the page's JavaScript world.
document.addEventListener("cue-margin:read-caption-language", (event) => {
  const player = event.target;
  if (!(player instanceof HTMLElement)) return;

  let track;
  try {
    track = player.getOption?.("captions", "track");
  } catch {
    // The captions module may not have loaded yet.
  }
  const active = Array.from(player.querySelector("video")?.textTracks || []).find((item) => item.mode === "showing");
  const language = track?.translationLanguage?.languageCode || track?.languageCode || active?.language;
  player.dispatchEvent(new CustomEvent("cue-margin:caption-language", {
    detail: typeof language === "string" ? language : ""
  }));
});
