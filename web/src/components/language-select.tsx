import { ChevronDown, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { changeLanguage } from "../i18n";

export function LanguageSelect({ id }: { id?: string }) {
  const { t, i18n } = useTranslation();
  return (
    <span className="language-select">
      <Globe size={15} aria-hidden="true" />
      <select
        id={id}
        aria-label={id ? undefined : t("common.language")}
        value={i18n.resolvedLanguage}
        onChange={(event) => void changeLanguage(event.target.value)}
      >
        <option value="en" lang="en">
          English
        </option>
        <option value="zh-CN" lang="zh-CN">
          简体中文
        </option>
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  );
}
