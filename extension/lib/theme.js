export const themeKey = "cueMargin.theme";
export const defaultTheme = "paper";

const themes = [
  [defaultTheme, "纸白"],
  ["charcoal", "炭黑"],
  ["navy", "藏青"],
  ["honey", "蜂蜜黄"],
  ["lilac", "雾紫"],
  ["brick", "砖红"],
  ["peach", "桃粉"]
];

export function normalizeTheme(value) {
  return themes.some(([id]) => id === value) ? value : defaultTheme;
}

export function mountThemePicker(fieldset, change) {
  const radios = new Map();
  for (const [id, name] of themes) {
    const label = document.createElement("label");
    label.className = "theme-choice";
    const radio = document.createElement("input");
    radio.className = "theme-radio";
    radio.type = "radio";
    radio.name = "appearance-theme";
    radio.value = id;
    radio.checked = id === defaultTheme;
    const tile = document.createElement("span");
    tile.className = "theme-tile";
    const sample = document.createElement("span");
    sample.className = "theme-sample";
    sample.dataset.theme = id;
    sample.setAttribute("aria-hidden", "true");
    tile.append(sample, name);
    label.append(radio, tile);
    fieldset.append(label);
    radios.set(id, radio);
  }
  fieldset.addEventListener("change", (event) => change(event.target.value));
  return (value) => { radios.get(value).checked = true; };
}
