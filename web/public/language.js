// Both the app and the cached offline page choose a language before rendering.
function preferredLanguage() {
  try {
    const saved = localStorage.getItem("rookery-language");
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch (error) {
    console.warn("Could not read the language preference", error);
  }
  for (const language of navigator.languages) {
    if (/^zh(-|$)/i.test(language)) return "zh-CN";
    if (/^en(-|$)/i.test(language)) return "en";
  }
  return "en";
}

document.documentElement.lang = preferredLanguage();
