import { Dialog } from "@base-ui/react/dialog";
import { Switch } from "@base-ui/react/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "./components/language-select";
import { request } from "./api";
import { Button } from "./components/ui/button";

const settingsKey = ["mail-settings"] as const;
const settingsPath = "/api/settings";
type MailSettings = { auto_load_remote_content: boolean };

async function requestSettings(options: Parameters<typeof request>[1]) {
  const settings = await request<MailSettings>(settingsPath, options);
  if (typeof settings?.auto_load_remote_content !== "boolean") {
    throw new Error("Invalid mailbox settings response.");
  }
  return settings;
}

export function useMailSettings(messageId?: number) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (value: boolean) => requestSettings({ body: { auto_load_remote_content: value } }),
    onMutate: () => client.cancelQueries({ queryKey: settingsKey }),
    onSuccess: (settings) => {
      client.setQueryData(settingsKey, settings);
    },
    onError: () => client.resetQueries({ queryKey: settingsKey }),
  });
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => requestSettings({ signal }),
    enabled: !save.isPending,
    networkMode: "always",
    staleTime: 0,
  });
  useEffect(() => {
    // Switching windows can return focus without a visibility change.
    function revalidate() {
      void client.refetchQueries(
        { queryKey: settingsKey, type: "active" },
        { cancelRefetch: false },
      );
    }
    // Another device may have changed the mailbox preference while this tab stayed open.
    if (messageId !== undefined) revalidate();
    window.addEventListener("focus", revalidate);
    return () => window.removeEventListener("focus", revalidate);
  }, [client, messageId]);
  const saved = query.isSuccess ? query.data.auto_load_remote_content : undefined;
  return { query, save, saved, autoLoadRemote: saved === true && !save.isPending };
}

export function MailSettingsDialog({
  open,
  onOpenChange,
  finalFocus,
  settings: { query, save, saved },
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: ComponentProps<typeof Dialog.Popup>["finalFocus"];
  settings: ReturnType<typeof useMailSettings>;
}) {
  const { t } = useTranslation();
  const done = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="mail-overlay" />
        <Dialog.Viewport className="mail-overlay-viewport">
          <Dialog.Popup
            className="mail-dialog mail-settings-dialog"
            initialFocus={done}
            finalFocus={finalFocus}
          >
            <Dialog.Title className="mail-dialog-title">{t("settings.title")}</Dialog.Title>
            <div className="mail-setting">
              <label htmlFor="mail-language">{t("settings.localLanguage")}</label>
              <LanguageSelect id="mail-language" />
            </div>
            <div className="mail-setting">
              <label htmlFor="mail-auto-load-remote" id="mail-auto-load-remote-label">
                {t("settings.remote")}
              </label>
              <Switch.Root
                id="mail-auto-load-remote"
                className="mail-setting-switch"
                aria-labelledby="mail-auto-load-remote-label"
                aria-describedby="mail-auto-load-remote-description"
                checked={saved === true}
                disabled={saved === undefined || query.isFetching || save.isPending}
                onCheckedChange={(enabled) => save.mutate(enabled)}
              >
                <Switch.Thumb className="mail-setting-switch-thumb" />
              </Switch.Root>
              <p id="mail-auto-load-remote-description">{t("settings.privacy")}</p>
            </div>
            <div className="mail-dialog-actions mail-settings-actions">
              <div className="mail-settings-status">
                {save.isError && (
                  <p className="mail-inline-error" role="alert">
                    {t("settings.saveFailed")}
                  </p>
                )}
                {query.isError ? (
                  <>
                    <p className="mail-inline-error" role="alert">
                      {t("settings.loadFailed")}
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={query.isFetching}
                      onClick={() => void query.refetch()}
                    >
                      {t("common.retry")}
                    </Button>
                  </>
                ) : save.isPending ? (
                  <p role="status">{t("settings.saving")}</p>
                ) : query.isPending ? (
                  <p role="status">{t("settings.loading")}</p>
                ) : null}
              </div>
              <Dialog.Close
                ref={done}
                render={
                  <Button size="sm" variant="outline">
                    {t("common.done")}
                  </Button>
                }
              />
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
