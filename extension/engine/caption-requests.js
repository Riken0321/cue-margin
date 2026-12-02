import { captions } from "./providers.js";

export const captionRequestStateKey = "cueMargin.captionRequestState";

const automaticWaitLimit = 10000;
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function rateLimitMessage(remaining) {
  const seconds = Math.max(1, Math.ceil(remaining / 1000));
  return new Error(`Supadata 暂时限速，请 ${seconds} 秒后重试。`);
}

export async function requestCaptionTrack(keys, video, language, { job, state, saveState, clearJob }) {
  const current = { ...state };
  async function remember(field, value) {
    if (current[field] === value) return;
    current[field] = value;
    await saveState(current).catch(() => {});
  }

  async function request(key, jobId) {
    for (let attempt = 0; ; attempt += 1) {
      const remaining = (current.retryAt || 0) - Date.now();
      if (remaining > automaticWaitLimit) throw rateLimitMessage(remaining);
      if (remaining > 0) await delay(remaining);
      try {
        return await captions(key.value, video, jobId, language);
      } catch (error) {
        if (error.code !== "supadata-rate-limited") throw error;
        await remember("retryAt", error.retryAt);
        if (attempt > 0) throw rateLimitMessage(current.retryAt - Date.now());
      }
    }
  }

  const pending = job && keys.some(({ id }) => id === job.keyId) ? job : null;
  const preferred = pending?.keyId ?? current.activeKeyId;
  const start = Math.max(0, keys.findIndex(({ id }) => id === preferred));
  const ordered = [...keys.slice(start), ...keys.slice(0, start)];
  for (const key of ordered) {
    const jobId = pending?.keyId === key.id ? pending.id : null;
    if (!jobId) await remember("activeKeyId", key.id);
    try {
      return { result: await request(key, jobId), keyId: key.id };
    } catch (error) {
      if (error.code !== "supadata-monthly-quota") throw error;
      if (jobId) await clearJob();
    }
  }
  throw new Error("已保存的 Supadata API Key 月额度均已用完，请等额度重置后重试。");
}
