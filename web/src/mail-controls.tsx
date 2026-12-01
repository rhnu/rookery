import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowDown, ArrowUp, CornerDownLeft, Search, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef } from "react";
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

export const mailSubject = (subject: string) => subject || "(No subject)";

const fullDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const todayTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function MailTime({ timestamp, abbreviated }: { timestamp: number; abbreviated?: boolean }) {
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.valueOf())) return null;
  const full = fullDate.format(date);
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={date.toISOString()} title={full}>
      {abbreviated ? (today ? todayTime : shortDate).format(date) : full}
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
            <Dialog.Title className="sr-only">Commands</Dialog.Title>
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
                  aria-label="Find a command"
                  placeholder="Find a command…"
                />
                <Dialog.Close
                  render={
                    <IconButton label="Close commands">
                      <X />
                    </IconButton>
                  }
                />
              </div>
              <Autocomplete.Empty className="mail-command-empty">
                No matching commands.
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
              <span>Navigate</span>
              <kbd>
                <CornerDownLeft size={11} />
              </kbd>
              <span>Run</span>
              <kbd>Esc</kbd>
              <span>Close</span>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
