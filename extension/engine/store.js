import { captionLanguage, cueLayoutVersion, defaultCaptionLanguage, matchesCaptionLanguage, refreshCueLayout } from "../lib/timeline.js";

let connection;

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("cue-margin-library", 3);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        const captionTracks = db.objectStoreNames.contains("captionTracks")
          ? request.transaction.objectStore("captionTracks")
          : db.createObjectStore("captionTracks", { keyPath: ["video", "requestedLanguage"] });
        captionTracks.createIndex("savedAt", "savedAt");
        if (!db.objectStoreNames.contains("clips")) {
          const clips = db.createObjectStore("clips", { keyPath: "id" });
          clips.createIndex("video", "video");
        }
        if (event.oldVersion < 2 && db.objectStoreNames.contains("tracks")) {
          const entries = request.transaction.objectStore("tracks").openCursor();
          entries.onsuccess = () => {
            const cursor = entries.result;
            if (!cursor) return;
            const track = cursor.value;
            const language = captionLanguage(track.language);
            if (track.cues?.length && language) {
              const requestedLanguage = matchesCaptionLanguage(language, defaultCaptionLanguage)
                ? defaultCaptionLanguage
                : language;
              captionTracks.put({ ...track, requestedLanguage });
            }
            cursor.continue();
          };
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      connection = null;
      throw error;
    });
  }
  return connection;
}

async function useStore(collection, mode, operate) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(collection, mode);
    let result;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error || new Error("无法写入本地资料库。"));
    operate(transaction.objectStore(collection), (value) => { result = value; });
  });
}

function read(collection, key) {
  return useStore(collection, "readonly", (store, finish) => {
    const request = store.get(key);
    request.onsuccess = () => finish(request.result ?? null);
  });
}

function put(collection, value) {
  return useStore(collection, "readwrite", (store) => { store.put(value); });
}

function update(collection, id, makeChanges) {
  return useStore(collection, "readwrite", (store, finish) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const next = request.result && makeChanges(request.result);
      if (next && next !== request.result) store.put(next);
      finish(next || null);
    };
  });
}

export async function readTrack(video, language) {
  const key = [video, language];
  const track = await read("captionTracks", key);
  if (!track?.cues?.length || track.cueLayout === cueLayoutVersion) return track;
  return update("captionTracks", key, refreshCueLayout);
}

export const writeTrack = (track) => put("captionTracks", track);

export function addTranslations(video, language, revision, result) {
  return update("captionTracks", [video, language], (current) => current.revision === revision
    ? { ...current, translated: { ...current.translated, ...result } }
    : null);
}

export async function trimTracks(limit = 200) {
  await useStore("captionTracks", "readwrite", (store) => {
    const request = store.index("savedAt").openKeyCursor(null, "prev");
    let seen = 0;
    request.onsuccess = () => {
      const entry = request.result;
      if (!entry) return;
      seen += 1;
      if (seen > limit) store.delete(entry.primaryKey);
      entry.continue();
    };
  });
}

export const addClip = (clip) => put("clips", clip);
export const readClip = (id) => read("clips", id);
export const updateClip = (id, values) => update("clips", id, (existing) => ({ ...existing, ...values }));

export function listClips(video) {
  return useStore("clips", "readonly", (store, finish) => {
    const request = video ? store.index("video").getAll(video) : store.getAll();
    request.onsuccess = () => finish(request.result.sort((a, b) => b.savedAt - a.savedAt));
  });
}

export function deleteClip(id) {
  return useStore("clips", "readwrite", (store) => { store.delete(id); });
}

export function clearClips(video) {
  return useStore("clips", "readwrite", (store) => {
    if (!video) {
      store.clear();
      return;
    }
    const keys = store.index("video").getAllKeys(video);
    keys.onsuccess = () => {
      for (const key of keys.result) store.delete(key);
    };
  });
}
