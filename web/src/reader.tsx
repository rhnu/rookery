import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import {
  ArrowLeft,
  ChevronDown,
  CircleAlert,
  Clock3,
  Download,
  Folder,
  FolderInput,
  Inbox,
  List,
  LoaderCircle,
  Mail,
  MailOpen,
  Paperclip,
  RotateCcw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { Button } from "./components/ui/button";
import { IconButton, MailState, MailTime, mailSubject } from "./mail-controls";
import type {
  ExternalResource,
  Folder as MailFolder,
  MessageChange,
  MessageDetail,
} from "./mail-data";

export function messageActions(message: MessageDetail) {
  return {
    star: {
      label: message.starred ? "Remove star" : "Star message",
      icon: Star,
      change: { action: "star", value: !message.starred } as const,
    },
    read: {
      label: message.read ? "Mark as unread" : "Mark as read",
      icon: message.read ? Mail : MailOpen,
      change: { action: "read", value: !message.read } as const,
    },
    filing:
      message.folder === "trash"
        ? { label: "Restore message", icon: RotateCcw, change: { action: "restore" } as const }
        : { label: "Move to Trash", icon: Trash2, change: { action: "trash" } as const },
  };
}

export function moveDestinations(message: MessageDetail, folders: MailFolder[]) {
  if (message.folder === "trash") return [];
  return [
    { id: "inbox", name: "Inbox", icon: Inbox },
    ...folders.map((folder) => ({ id: String(folder.id), name: folder.name, icon: Folder })),
  ].filter((folder) => folder.id !== message.folder);
}

const fileSize = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function attachmentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${fileSize.format(bytes / 1024)} KB`;
  return `${fileSize.format(bytes / 1024 ** 2)} MB`;
}

const resourceKinds = { image: "Image", stylesheet: "Stylesheet", font: "Font" } as const;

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
  return (
    <Dialog.Root>
      <Dialog.Trigger
        ref={button}
        render={
          <Button size="sm" variant="ghost">
            <List /> External resources ({resources.length})
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="mail-overlay" />
        <Dialog.Viewport className="mail-overlay-viewport">
          <Dialog.Popup className="mail-dialog mail-resources-dialog" data-mail-reader-dialog="">
            <div className="mail-dialog-header">
              <Dialog.Title className="mail-dialog-title">External resources</Dialog.Title>
              <Dialog.Close
                render={
                  <IconButton label="Close external resources">
                    <X />
                  </IconButton>
                }
              />
            </div>
            <Dialog.Description>
              These addresses are declared directly in the HTML message.
            </Dialog.Description>
            <ul
              className="mail-resources-list"
              aria-label="External resource addresses"
              tabIndex={0}
            >
              {resources.map((resource) => (
                <li key={`${resource.kind}:${resource.url}`}>
                  <span className="mail-resource-kind">{resourceKinds[resource.kind]}</span>
                  {!isHttps(resource) && (
                    <span className="mail-resource-blocked">Always blocked (requires HTTPS)</span>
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
  const [format, setFormat] = useState<"text" | "html">("html");
  const [allowRemoteOnce, setAllowRemoteOnce] = useState(false);
  const resourcesButton = useRef<HTMLButtonElement>(null);

  if (message.status === "pending") {
    return (
      <MailState
        icon={<Clock3 />}
        title="Processing message"
        description="The body and attachments will be available when processing finishes."
        action={
          <Button size="sm" variant="outline" disabled={fetching} onClick={refresh}>
            {fetching ? "Refreshing…" : "Refresh message"}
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
        title="Couldn’t process this message"
        description="The body and attachments are unavailable."
      />
    );
  }

  const showHtml = message.has_html && (format === "html" || !message.text);
  const showFormats = message.has_html && Boolean(message.text);
  const resources = message.has_html ? message.external_resources : [];
  const hasHttps = resources.some(isHttps);
  const remoteMode = hasHttps ? (allowRemoteOnce ? "once" : autoLoadRemote ? "auto" : null) : null;
  const bodyUrl = `/api/messages/${message.id}/body${remoteMode ? `?remote=${remoteMode}` : ""}`;

  return (
    <>
      {(showFormats || resources.length > 0) && (
        <div className="mail-body-controls">
          {showFormats && (
            <div className="mail-body-formats" role="group" aria-label="Message format">
              {(
                [
                  ["html", "HTML"],
                  ["text", "Plain text"],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  size="sm"
                  variant={format === value ? "secondary" : "ghost"}
                  aria-pressed={format === value}
                  onClick={() => setFormat(value)}
                >
                  {label}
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
          <p role="status">{remoteMode ? "HTTPS content allowed" : "Remote content blocked"}</p>
          {hasHttps && !remoteMode && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                resourcesButton.current?.focus({ preventScroll: true });
                setAllowRemoteOnce(true);
              }}
            >
              Load remote content
            </Button>
          )}
        </div>
      )}
      {showHtml ? (
        <iframe
          key={bodyUrl}
          className="mail-html-frame"
          title="HTML message body"
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          src={bodyUrl}
        />
      ) : message.text ? (
        <div className="mail-plain-body">{message.text}</div>
      ) : (
        <p className="mail-empty-body">This message has no body.</p>
      )}
      {message.attachments.length > 0 && (
        <section className="mail-attachments" aria-labelledby="mail-attachments-title">
          <h3 id="mail-attachments-title">
            <Paperclip size={15} /> Attachments <span>({message.attachments.length})</span>
          </h3>
          <ul>
            {message.attachments.map((attachment) => (
              <li key={attachment.part}>
                <a
                  href={`/api/messages/${message.id}/attachments/${attachment.part}`}
                  download
                  aria-label={`Download ${attachment.name}, ${attachmentSize(attachment.size)}`}
                >
                  <span className="mail-attachment-file">
                    <strong title={attachment.name}>{attachment.name}</strong>
                    <span>{attachmentSize(attachment.size)}</span>
                  </span>
                  <Download size={16} aria-hidden="true" />
                </a>
              </li>
            ))}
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
      <section className="mail-reader mail-reader-idle" aria-label="Message reader">
        <MailState
          icon={<Mail />}
          title="Select a message"
          description="Choose a message from the list to read it here."
        />
      </section>
    );
  }

  const actions = message && messageActions(message);
  const destinations = message ? moveDestinations(message, folders) : [];
  return (
    <section className="mail-reader" aria-label="Message reader">
      <div className="mail-reader-toolbar">
        <Button ref={back} size="sm" variant="ghost" onClick={onClose} title="Back to messages">
          <ArrowLeft /> <span>Back</span>
        </Button>
        {message && actions && (
          <div className="mail-reader-actions" role="group" aria-label="Message actions">
            <IconButton
              label={actions.star.label}
              data-starred={message.starred || undefined}
              aria-pressed={message.starred}
              aria-disabled={pending}
              onClick={() => onChange(message.id, actions.star.change)}
            >
              <actions.star.icon />
            </IconButton>
            <IconButton
              label={actions.read.label}
              aria-disabled={pending}
              onClick={() => onChange(message.id, actions.read.change)}
            >
              <actions.read.icon />
            </IconButton>
            <span className="mail-toolbar-divider" />
            {destinations.length > 0 && (
              <Menu.Root>
                <Menu.Trigger
                  disabled={pending}
                  aria-label="Move message to folder"
                  title="Move message to folder"
                  render={
                    <Button size="sm" variant="ghost">
                      <FolderInput />
                      <ChevronDown size={12} />
                    </Button>
                  }
                />
                <Menu.Portal>
                  <Menu.Positioner className="mail-menu-positioner" sideOffset={6} align="end">
                    <Menu.Popup className="mail-menu">
                      <div className="mail-menu-label">Move to</div>
                      {destinations.map(({ id, name, icon: Icon }) => (
                        <Menu.Item
                          key={id}
                          className="mail-menu-item"
                          onClick={() => onChange(message.id, { action: "move", folder: id })}
                        >
                          <Icon size={15} />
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
              <actions.filing.icon />
            </IconButton>
          </div>
        )}
      </div>
      <div className="mail-reader-scroll" key={messageId} aria-busy={fetching}>
        {message ? (
          <article className="mail-detail">
            <header className="mail-detail-header">
              <h2 ref={heading} tabIndex={-1}>
                {mailSubject(message.subject)}
              </h2>
              <dl>
                <dt>From</dt>
                <dd>{message.sender || "Unknown sender"}</dd>
                <dt>Delivered to</dt>
                <dd>
                  {message.recipient ? (
                    <button
                      className="mail-recipient-link"
                      type="button"
                      title="Filter by this recipient"
                      onClick={() => onRecipientFilter(message.recipient)}
                    >
                      {message.recipient}
                    </button>
                  ) : (
                    "Unknown recipient"
                  )}
                </dd>
                <dt>Received</dt>
                <dd>
                  <MailTime timestamp={message.received_at} />
                </dd>
              </dl>
            </header>
            {error && (
              <p className="mail-inline-error" role="alert">
                Couldn’t refresh the message. {error}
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
            title="Couldn’t open the message"
            description={error}
            action={
              <Button size="sm" variant="outline" disabled={fetching} onClick={refresh}>
                Try again
              </Button>
            }
          />
        ) : (
          <MailState icon={<LoaderCircle className="mail-spinner" />} title="Loading message…" />
        )}
      </div>
    </section>
  );
}
