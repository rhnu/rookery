import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en";
import zhCN from "./locales/zh-CN";

type Translations<T> = { [Key in keyof T]: T[Key] extends string ? string : Translations<T[Key]> };

declare module "i18next" {
  interface CustomTypeOptions {
    resources: { translation: typeof en };
    strictKeyChecks: true;
  }
}

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    "zh-CN": { translation: zhCN satisfies Translations<typeof en> },
  },
  lng: document.documentElement.lang,
  fallbackLng: "en",
  initAsync: false,
  interpolation: { escapeValue: false },
});

export async function changeLanguage(language: string) {
  await i18n.changeLanguage(language);
  document.documentElement.lang = language;
  try {
    localStorage.setItem("rookery-language", language);
  } catch (error) {
    console.warn("Could not save the language preference", error);
  }
}
