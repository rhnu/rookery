import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowDown, ArrowUp, CornerDownLeft, Search, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./components/ui/button";

export function IconButton({
  label,
  children,
  ...props
}: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      type="button"
      data-mail-icon=""
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </Button>
  );
}

export function MailState({
  icon,
  title,
  description,
  action,
  error,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  error?: boolean;
}) {
  return (
    <div className="mail-state" role={error ? "alert" : "status"}>
      <div className="mail-state-icon" aria-hidden="true">
        {icon}
      </div>
      <div className="mail-state-title">{title}</div>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

/** The API combines multiple senders into one string. Keep ambiguous values intact. */
export function splitSender(sender: string): { name: string; address?: string } {
  const match = /^([^<>,\r\n]+) (<[^<>,\s]+>)$/.exec(sender);
  return match ? { name: match[1], address: match[2] } : { name: sender };
}

// Reuse the same formatters for every row in a mailbox.
function dateFormats(language: string) {
  return {
    full: new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }),
    today: new Intl.DateTimeFormat(language, { timeStyle: "short" }),
    short: new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }),
  };
}

const formats = { en: dateFormats("en"), "zh-CN": dateFormats("zh-CN") };

export function MailTime({ timestamp, abbreviated }: { timestamp: number; abbreviated?: boolean }) {
  const { i18n } = useTranslation();
  const formatter = i18n.resolvedLanguage === "zh-CN" ? formats["zh-CN"] : formats.en;
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.valueOf())) return null;
  const full = formatter.full.format(date);
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={date.toISOString()} title={full}>
      {abbreviated ? (today ? formatter.today : formatter.short).format(date) : full}
    </time>
  );
}

export type MailCommand = {
  id: string;
  title: string;
  icon: ReactNode;
  keys?: string;
  focusManaged?: boolean;
  act: () => void;
};

export function CommandDialog({
  open,
  onOpenChange,
  commands,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: MailCommand[];
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const focusManaged = useRef(false);

  useLayoutEffect(() => {
    if (open) focusManaged.current = false;
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="mail-overlay" />
        <Dialog.Viewport className="mail-overlay-viewport">
          <Dialog.Popup
            className="mail-dialog mail-command-dialog"
            initialFocus={input}
            finalFocus={() => !focusManaged.current}
          >
            <Dialog.Title className="sr-only">{t("commands.title")}</Dialog.Title>
            <Autocomplete.Root
              items={commands}
              inline
              open
              autoHighlight="always"
              itemToStringValue={(item: MailCommand) => item.title}
            >
              <div className="mail-command-input">
                <Search aria-hidden="true" size={18} />
                <Autocomplete.Input
                  ref={input}
                  aria-label={t("commands.find")}
                  placeholder={t("commands.placeholder")}
                />
                <Dialog.Close
                  render={
                    <IconButton label={t("commands.close")}>
                      <X />
                    </IconButton>
                  }
                />
              </div>
              <Autocomplete.Empty className="mail-command-empty">
                {t("commands.empty")}
              </Autocomplete.Empty>
              <Autocomplete.List className="mail-command-list">
                {(command: MailCommand) => (
                  <Autocomplete.Item
                    key={command.id}
                    value={command}
                    className="mail-command-item"
                    onClick={() => {
                      focusManaged.current = command.focusManaged === true;
                      onOpenChange(false);
                      window.requestAnimationFrame(command.act);
                    }}
                  >
                    {command.icon}
                    <span>{command.title}</span>
                    {command.keys && <kbd>{command.keys}</kbd>}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
            </Autocomplete.Root>
            <div className="mail-command-hint" aria-hidden="true">
              <kbd>
                <ArrowUp size={11} />
              </kbd>
              <kbd>
                <ArrowDown size={11} />
              </kbd>
              <span>{t("commands.navigate")}</span>
              <kbd>
                <CornerDownLeft size={11} />
              </kbd>
              <span>{t("commands.run")}</span>
              <kbd>Esc</kbd>
              <span>{t("commands.dismiss")}</span>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
