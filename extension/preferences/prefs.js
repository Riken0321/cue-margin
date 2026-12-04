import { preferencesKey } from "../lib/service.js";
import { readCaptionKeys } from "../lib/caption-keys.js";
import { defaultTheme, mountThemePicker, normalizeTheme, themeKey } from "../lib/theme.js";
import { validatedLead } from "../lib/timeline.js";
import { verifyDeepSeekKey } from "../engine/providers.js";

const form = document.querySelector("#preferences");
const captionKeySettings = document.querySelector("#caption-key-settings");
const captionKeys = document.querySelector("#caption-keys");
const captionKeyRow = document.querySelector("#caption-key-row");
const addCaptionKey = document.querySelector("#add-caption-key");
const translationKey = document.querySelector("#ai-key");
const translationKeyResult = document.querySelector("#ai-key-result");
const lead = document.querySelector("#lead");
const result = document.querySelector("#result");
const submit = form.querySelector('button[type="submit"]');
const themePicker = document.querySelector("#theme-picker");
const themeResult = document.querySelector("#theme-result");
const setPickerTheme = mountThemePicker(themePicker, changeTheme);
let savedCaptionKeys = [];
let currentTheme = defaultTheme;
let themeChanged = false;
let themeRequest = 0;

function labelKeyRows() {
  [...captionKeys.children].forEach((row, index) => {
    const input = row.querySelector("input");
    input.id = index === 0 ? "caption-key" : `caption-key-${index + 1}`;
    input.setAttribute("aria-label", `Supadata API Key ${index + 1}`);
    row.querySelector("button").setAttribute("aria-label", `移除 Key ${index + 1}`);
  });
}

function appendKeyRow(value = "") {
  const row = captionKeyRow.content.firstElementChild.cloneNode(true);
  const input = row.querySelector("input");
  input.value = value;
  row.querySelector("button").addEventListener("click", () => {
    const neighbor = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    if (neighbor) {
      labelKeyRows();
      neighbor.querySelector("input").focus();
    } else {
      addBlankKey();
    }
  });
  captionKeys.append(row);
  return input;
}

function addBlankKey() {
  const input = appendKeyRow();
  labelKeyRows();
  input.focus();
}

function renderKeyRows() {
  captionKeys.replaceChildren();
  if (!savedCaptionKeys.length) appendKeyRow();
  for (const { value } of savedCaptionKeys) appendKeyRow(value);
  labelKeyRows();
}

addCaptionKey.addEventListener("click", addBlankKey);

function showTheme(value) {
  currentTheme = normalizeTheme(value);
  document.documentElement.dataset.theme = currentTheme;
  setPickerTheme(currentTheme);
}

async function changeTheme(theme) {
  const request = ++themeRequest;
  themeResult.textContent = "";
  try {
    await chrome.storage.local.set({ [themeKey]: theme });
  } catch {
    if (request !== themeRequest) return;
    setPickerTheme(currentTheme);
    themeResult.textContent = "主题未保存，请重试。";
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[themeKey]) return;
  themeChanged = true;
  showTheme(changes[themeKey].newValue);
});

async function load() {
  const { [preferencesKey]: fields = {}, [themeKey]: theme } = await chrome.storage.local.get([preferencesKey, themeKey]);
  if (!themeChanged) showTheme(theme);
  savedCaptionKeys = readCaptionKeys(fields);
  renderKeyRows();
  translationKey.value = fields.translationKey || "";
  lead.value = validatedLead(fields.leadSeconds);
}

submit.disabled = true;
void load().catch(() => {
  result.textContent = "无法读取设置。请确认你在扩展设置页中。";
  renderKeyRows();
}).finally(() => {
  submit.disabled = false;
  captionKeySettings.disabled = false;
  themePicker.disabled = false;
});

translationKey.addEventListener("input", () => {
  translationKey.removeAttribute("aria-invalid");
  translationKeyResult.textContent = "";
  result.textContent = "";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  const key = translationKey.value.trim();
  submit.disabled = true;
  captionKeySettings.disabled = true;
  translationKey.readOnly = true;
  lead.readOnly = true;
  translationKey.removeAttribute("aria-invalid");
  translationKeyResult.textContent = "";
  result.textContent = key ? "正在核验 DeepSeek API Key…" : "";
  let verification;
  try {
    if (key) verification = await verifyDeepSeekKey(key);
    const existingIds = new Map(savedCaptionKeys.map(({ id, value }) => [value, id]));
    const values = [...captionKeys.querySelectorAll("input")].map(({ value }) => value.trim()).filter(Boolean);
    const keys = [...new Set(values)].map((value) => ({ id: existingIds.get(value) || crypto.randomUUID(), value }));
    await chrome.storage.local.set({
      [preferencesKey]: {
        captionKeys: keys,
        translationKey: key,
        leadSeconds: validatedLead(lead.valueAsNumber)
      }
    });
    savedCaptionKeys = keys;
    renderKeyRows();
    result.textContent = "已保存。";
    if (verification) {
      result.textContent += verification.hasBalance
        ? "DeepSeek API Key 已通过核验。"
        : "DeepSeek API Key 已通过核验，账户余额不足。";
    }
  } catch (error) {
    if (key && !verification) {
      if (error.code === "deepseek-invalid-key") translationKey.setAttribute("aria-invalid", "true");
      translationKeyResult.textContent = error.message;
      result.textContent = "设置未保存。";
      translationKey.focus();
    } else {
      result.textContent = "设置未保存，请重试。";
    }
  } finally {
    submit.disabled = false;
    captionKeySettings.disabled = false;
    translationKey.readOnly = false;
    lead.readOnly = false;
  }
});
