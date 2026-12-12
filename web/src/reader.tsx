import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import type { TFunction } from "i18next";
import {
  ArrowLeft,
  ChevronDown,
  CircleAlert,
  Clock3,
  Download,
  File,
  Folder,
  FolderInput,
  Inbox,
  List,
  LoaderCircle,
  Mail,
  MailOpen,
  Paperclip,
  RotateCcw,
  Shield,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./components/ui/button";
import { IconButton, MailState, MailTime, splitSender } from "./mail-controls";
import type {
  ExternalResource,
  Folder as MailFolder,
  MessageChange,
  MessageDetail,
} from "./mail-data";
import "./reader.css";

export function messageActions(message: MessageDetail, t: TFunction) {
  return {
    star: {
      label: t(message.starred ? "actions.unstar" : "actions.star"),
      icon: Star,
      change: { action: "star", value: !message.starred } as const,
    },
    read: {
      label: t(message.read ? "reader.markUnread" : "reader.markRead"),
      icon: message.read ? Mail : MailOpen,
      change: { action: "read", value: !message.read } as const,
    },
    filing:
      message.folder === "trash"
        ? { label: t("reader.restore"), icon: RotateCcw, change: { action: "restore" } as const }
        : { label: t("reader.trash"), icon: Trash2, change: { action: "trash" } as const },
  };
}

export function moveDestinations(message: MessageDetail, folders: MailFolder[], t: TFunction) {
  if (message.folder === "trash") return [];
  return [
    { id: "inbox", name: t("folders.inbox"), icon: Inbox },
    ...folders.map((folder) => ({ id: String(folder.id), name: folder.name, icon: Folder })),
  ].filter((folder) => folder.id !== message.folder);
}

function attachmentSize(bytes: number, numberFormat: Intl.NumberFormat) {
  if (bytes < 1024) return `${numberFormat.format(bytes)} B`;
  if (bytes < 1024 ** 2) return `${numberFormat.format(bytes / 1024)} KB`;
  return `${numberFormat.format(bytes / 1024 ** 2)} MB`;
}

function isHttps(resource: ExternalResource) {
  return resource.url.startsWith("https://");
}

function ExternalResources({
  resources,
  button,
}: {
  resources: ExternalResource[];
  button: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();

  return (
    <Dialog.Root>
      <Dialog.Trigger
        ref={button}
        render={
          <Button size="sm" variant="ghost">
            <List aria-hidden="true" />{" "}
            {t("reader.externalResourcesCount", { count: resources.length })}
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="mail-overlay" />
        <Dialog.Viewport className="mail-overlay-viewport">
          <Dialog.Popup className="mail-dialog mail-resources-dialog" data-mail-reader-dialog="">
            <div className="mail-dialog-header">
              <Dialog.Title className="mail-dialog-title">
                {t("reader.externalResources")}
              </Dialog.Title>
              <Dialog.Close
                render={
                  <IconButton label={t("reader.closeExternalResources")}>
                    <X aria-hidden="true" />
                  </IconButton>
                }
              />
            </div>
            <Dialog.Description>{t("reader.externalResourcesDescription")}</Dialog.Description>
            <ul
              className="mail-resources-list"
              aria-label={t("reader.externalResourceAddresses")}
              tabIndex={0}
            >
              {resources.map((resource) => (
                <li key={`${resource.kind}:${resource.url}`}>
                  <span className="mail-resource-kind">
                    {t(`reader.resourceKinds.${resource.kind}`)}
                  </span>
                  {!isHttps(resource) && (
                    <span className="mail-resource-blocked">{t("reader.alwaysBlocked")}</span>
                  )}
                  <code>{resource.url}</code>
                </li>
              ))}
            </ul>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function MessageContent({
  message,
  fetching,
  autoLoadRemote,
  refresh,
}: {
  message: MessageDetail;
  fetching: boolean;
  autoLoadRemote: boolean;
  refresh: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [format, setFormat] = useState<"text" | "html">("html");
  const [allowRemoteOnce, setAllowRemoteOnce] = useState(false);
  const resourcesButton = useRef<HTMLButtonElement>(null);

  if (message.status === "pending") {
    return (
      <MailState
        icon={<Clock3 />}
        title={t("reader.processing")}
        description={t("reader.processingDescription")}
        action={
          <Button size="sm" variant="outline" disabled={fetching} onClick={refresh}>
            {t(fetching ? "reader.refreshing" : "reader.refresh")}
          </Button>
        }
      />
    );
  }

  if (message.status !== "ready") {
    return (
      <MailState
        error
        icon={<CircleAlert />}
        title={t("reader.processingFailed")}
        description={t("reader.processingFailedDescription")}
      />
    );
  }

  const showHtml = message.has_html && (format === "html" || !message.text);
  const showFormats = message.has_html && Boolean(message.text);
  const resources = message.has_html ? message.external_resources : [];
  const hasHttps = resources.some(isHttps);
  const remoteMode = hasHttps ? (allowRemoteOnce ? "once" : autoLoadRemote ? "auto" : null) : null;
  const bodyUrl = `/api/messages/${message.id}/body${remoteMode ? `?remote=${remoteMode}` : ""}`;
  const fileSize = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 });

  return (
    <>
      {(showFormats || resources.length > 0) && (
        <div className="mail-body-controls">
          {showFormats && (
            <div className="mail-body-formats" role="group" aria-label={t("reader.format")}>
              {(["html", "text"] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={format === value ? "secondary" : "ghost"}
                  aria-pressed={format === value}
                  onClick={() => setFormat(value)}
                >
                  {t(`reader.formats.${value}`)}
                </Button>
              ))}
            </div>
          )}
          {resources.length > 0 && (
            <ExternalResources resources={resources} button={resourcesButton} />
          )}
        </div>
      )}
      {showHtml && resources.length > 0 && (
        <div className="mail-remote-content">
          <p role="status">
            <Shield size={16} aria-hidden="true" />
            {t(remoteMode ? "reader.remoteAllowed" : "reader.remoteBlocked")}
          </p>
          {hasHttps && !remoteMode && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                resourcesButton.current?.focus({ preventScroll: true });
                setAllowRemoteOnce(true);
              }}
            >
              {t("reader.loadRemote")}
            </Button>
          )}
        </div>
      )}
      {showHtml ? (
        <iframe
          key={bodyUrl}
          className="mail-html-frame"
          title={t("reader.htmlBody")}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          src={bodyUrl}
        />
      ) : message.text ? (
        <div className="mail-plain-body">{message.text}</div>
      ) : (
        <p className="mail-empty-body">{t("reader.emptyBody")}</p>
      )}
      {message.attachments.length > 0 && (
        <section className="mail-attachments" aria-labelledby="mail-attachments-title">
          <h3 id="mail-attachments-title">
            <Paperclip size={18} aria-hidden="true" />
            {t("reader.attachments", { count: message.attachments.length })}
          </h3>
          <ul>
            {message.attachments.map((attachment) => {
              const size = attachmentSize(attachment.size, fileSize);
              return (
                <li key={attachment.part}>
                  <a
                    href={`/api/messages/${message.id}/attachments/${attachment.part}`}
                    download
                    aria-label={t("reader.downloadAttachment", { name: attachment.name, size })}
                  >
                    <File size={22} aria-hidden="true" />
                    <span className="mail-attachment-file">
                      <strong>{attachment.name}</strong>
                      <span>{size}</span>
                    </span>
                    <Download size={18} aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

export default function MailReader({
  messageId,
  message,
  error,
  fetching,
  autoLoadRemote,
  folders,
  pending,
  onClose,
  onChange,
  onRecipientFilter,
  refresh,
}: {
  messageId?: number;
  message?: MessageDetail;
  error: string | null;
  fetching: boolean;
  autoLoadRemote: boolean;
  folders: MailFolder[];
  pending: boolean;
  onClose: () => void;
  onChange: (id: number, change: MessageChange) => void;
  onRecipientFilter: (recipient: string) => void;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const back = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    if (messageId) (heading.current ?? back.current)?.focus({ preventScroll: true });
  }, [messageId]);

  useLayoutEffect(() => {
    if (message && document.activeElement === back.current) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [message]);

  if (!messageId) {
    return (
      <section className="mail-reader mail-reader-idle" aria-label={t("reader.label")}>
        <MailState
          icon={<Mail />}
          title={t("reader.idle")}
          description={t("reader.idleDescription")}
        />
      </section>
    );
  }

  const actions = message && messageActions(message, t);
  const destinations = message ? moveDestinations(message, folders, t) : [];
  const sender = splitSender(message?.sender || t("common.unknownSender"));
  return (
    <section className="mail-reader" aria-label={t("reader.label")}>
      <div className="mail-reader-toolbar">
        <Button ref={back} variant="ghost" onClick={onClose} title={t("actions.back")}>
          <ArrowLeft className="size-[18px]" aria-hidden="true" /> {t("reader.back")}
        </Button>
        {message && actions && (
          <div className="mail-reader-actions" role="group" aria-label={t("reader.actions")}>
            <IconButton
              label={actions.star.label}
              data-starred={message.starred || undefined}
              aria-pressed={message.starred}
              aria-disabled={pending}
              onClick={() => onChange(message.id, actions.star.change)}
            >
              <actions.star.icon className="size-5" aria-hidden="true" />
            </IconButton>
            <IconButton
              label={actions.read.label}
              aria-disabled={pending}
              onClick={() => onChange(message.id, actions.read.change)}
            >
              <actions.read.icon className="size-5" aria-hidden="true" />
            </IconButton>
            {destinations.length > 0 && (
              <Menu.Root>
                <Menu.Trigger
                  disabled={pending}
                  aria-label={t("reader.moveToFolder")}
                  title={t("reader.moveToFolder")}
                  render={
                    <Button variant="ghost">
                      <FolderInput className="size-5" aria-hidden="true" />
                      <ChevronDown className="size-3" aria-hidden="true" />
                    </Button>
                  }
                />
                <Menu.Portal>
                  <Menu.Positioner className="mail-menu-positioner" sideOffset={6} align="end">
                    <Menu.Popup className="mail-menu">
                      <div className="mail-menu-label">{t("reader.moveTo")}</div>
                      {destinations.map(({ id, name, icon: Icon }) => (
                        <Menu.Item
                          key={id}
                          className="mail-menu-item"
                          onClick={() => onChange(message.id, { action: "move", folder: id })}
                        >
                          <Icon size={15} aria-hidden="true" />
                          <span>{name}</span>
                        </Menu.Item>
                      ))}
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            )}
            <IconButton
              label={actions.filing.label}
              aria-disabled={pending}
              onClick={() => onChange(message.id, actions.filing.change)}
            >
              <actions.filing.icon className="size-5" aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </div>
      <div className="mail-reader-scroll" key={messageId} aria-busy={fetching}>
        {message ? (
          <article className="mail-detail">
            <header className="mail-detail-header">
              <h2 ref={heading} tabIndex={-1} dir="auto">
                {message.subject || t("common.noSubject")}
              </h2>
              <dl className="mail-detail-metadata">
                <div className="mail-detail-sender">
                  <dt className="sr-only">{t("reader.from")}</dt>
                  <dd>
                    <strong>{sender.name}</strong>
                    {sender.address && (
                      <>
                        {" "}
                        <span>{sender.address}</span>
                      </>
                    )}
                  </dd>
                </div>
                <div className="mail-detail-received">
                  <dt className="sr-only">{t("reader.received")}</dt>
                  <dd>
                    <MailTime timestamp={message.received_at} />
                  </dd>
                </div>
                <div className="mail-detail-recipient">
                  <dt>{t("common.deliveredTo")}</dt>
                  <dd>
                    {message.recipient ? (
                      <button
                        className="mail-recipient-link"
                        type="button"
                        title={t("filters.recipient", { address: message.recipient })}
                        onClick={() => onRecipientFilter(message.recipient)}
                      >
                        {message.recipient}
                      </button>
                    ) : (
                      t("common.unknownRecipient")
                    )}
                  </dd>
                </div>
              </dl>
            </header>
            {error && (
              <p className="mail-inline-error" role="alert">
                {t("reader.refreshFailed", { error })}
              </p>
            )}
            <MessageContent
              message={message}
              fetching={fetching}
              autoLoadRemote={autoLoadRemote}
              refresh={refresh}
            />
          </article>
        ) : error ? (
          <MailState
            error
            icon={<CircleAlert />}
            title={t("reader.openFailed")}
            description={error}
            action={
              <Button size="sm" variant="outline" disabled={fetching} onClick={refresh}>
                {t("common.retry")}
              </Button>
            }
          />
        ) : (
          <MailState icon={<LoaderCircle className="mail-spinner" />} title={t("reader.loading")} />
        )}
      </div>
    </section>
  );
}
