export const preferencesKey = "cueMargin.preferences";

export async function send(action, fields = {}) {
  let response;
  try {
    response = await chrome.runtime.sendMessage({ action, ...fields });
  } catch {
    throw new Error("扩展连接已断开。刷新 YouTube 页面后再试。");
  }
  if (!response?.ok) throw new Error(response?.error || "扩展没有返回结果。");
  return response.value;
}
