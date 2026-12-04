import i18next from "i18next";
import { z } from "zod";
import { de as zodDe, en as zodEn } from "zod/locales";

import { de } from "@/i18n/locales/de";
import { en } from "@/i18n/locales/en";

const locales = {
  en: { translations: en, zod: zodEn },
  de: { translations: de, zod: zodDe },
};

type Language = keyof typeof locales;

declare module "i18next" {
  interface CustomTypeOptions {
    // every top-level group is a namespace, which strict selectors start with
    resources: typeof en;
    enableSelector: "strict";
  }
}

function isLanguage(tag: string): tag is Language {
  return Object.hasOwn(locales, tag);
}

/** The first of the browser's preferred languages that the app is translated to, English otherwise. */
const language =
  navigator.languages.map((tag) => new Intl.Locale(tag).language).find(isLanguage) ?? "en";

/** The strings of the current language, for components that take them as an object. */
export const translations = locales[language].translations;

// Bundled resources make this synchronous, so modules can translate as soon as they are imported.
void i18next.init({
  resources: { [language]: translations },
  ns: Object.keys(en),
  lng: language,
  initAsync: false,
  enableSelector: "strict",
  // React escapes the rendered text
  interpolation: { escapeValue: false },
});

export const { t } = i18next;

// formatters in the language of the translations rather than the browser's default
export const compactNumber = new Intl.NumberFormat(language, { notation: "compact" });
export const decimalNumber = new Intl.NumberFormat(language, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
export const secondsDuration = new Intl.NumberFormat(language, {
  style: "unit",
  unit: "second",
  unitDisplay: "narrow",
  maximumFractionDigits: 1,
});
export const byteSize = new Intl.NumberFormat(language, {
  notation: "compact",
  style: "unit",
  unit: "byte",
  unitDisplay: "narrow",
});
// formats stored timestamps, which are epoch milliseconds, in the user's time zone
export const dateTime = new Intl.DateTimeFormat(language, {
  dateStyle: "medium",
  timeStyle: "short",
});

document.documentElement.lang = language;
z.config(locales[language].zod());
