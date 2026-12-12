import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  CircleAlert,
  Command,
  Folder,
  Inbox,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { CommandDialog, IconButton, type MailCommand } from "./mail-controls";
import {
  type MailFilters,
  type MailLocation,
  type MessageChange,
  type MessageDetail,
  messageKey,
  useChangeMessage,
  useCreateFolder,
  useFolders,
  useMessage,
  useMessages,
  usePendingMessageIds,
} from "./mail-data";
import { activateMailLink, MailFiltersForm, MessageList } from "./mail-list";
import { MailSettingsDialog, useMailSettings } from "./mail-settings";
import { mailHref } from "./navigation";
import MailReader, { messageActions, moveDestinations } from "./reader";
import { requestError } from "./request-error";
import "./mailbox.css";

const useCommandKey = /Mac|iPhone|iPad/.test(navigator.platform);
const compactScreen = "(max-width: 740px)";
const drawerScreen = "(max-width: 930px)";

type MailboxProps = {
  folder: string;
  messageId?: number;
  filters: MailFilters;
  navigate: (location: MailLocation, replace?: boolean) => void;
  onLogout: () => void;
  signingOut: boolean;
};

type FolderItem = { id: string; name: string; icon: typeof Inbox; empty?: string };

function folderStillMatches(folder: string, change: MessageChange, message?: MessageDetail) {
  switch (change.action) {
    case "trash":
      return folder === "trash";
    case "move":
      return folder === "starred" || folder === change.folder;
    case "restore":
      if (folder === "trash") return false;
      if (folder === "starred") return message?.starred === true;
      return !message || message.folder === "trash" || message.folder === folder;
    default:
      return true;
  }
}

export default function Mailbox({
  folder,
  messageId,
  filters,
  navigate,
  onLogout,
  signingOut,
}: MailboxProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const folders = useFolders();
  const messages = useMessages(folder, filters);
  const message = useMessage(messageId);
  const { mutateAsync: mutateMessage } = useChangeMessage();
  const createFolder = useCreateFolder();
  const pendingChanges = usePendingMessageIds();
  const settings = useMailSettings(messageId);
  const location = { folder, messageId, filters };
  const locationRef = useRef(location);
  const detail = message.data;
  const items = messages.data?.pages.flat() ?? [];
  const builtInFolders = [
    { id: "inbox", name: t("folders.inbox"), icon: Inbox, empty: t("folders.emptyInbox") },
    { id: "starred", name: t("folders.starred"), icon: Star, empty: t("folders.emptyStarred") },
    { id: "trash", name: t("folders.trash"), icon: Trash2, empty: t("folders.emptyTrash") },
  ];
  const customFolders = (folders.data ?? []).map(({ id, name }) => ({
    id: String(id),
    name,
    icon: Folder,
  }));
  const allFolders: FolderItem[] = [...builtInFolders, ...customFolders];
  const folderInfo = allFolders.find((item) => item.id === folder);
  const folderEmpty = folderInfo?.empty ?? t("folders.emptyFolder");
  const FolderIcon = folderInfo?.icon ?? Folder;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState<{ error: unknown } | "empty">();
  const [notice, setNotice] = useState<{ id: number; change: MessageChange; error: unknown }>();
  const listHeading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const folderTrigger = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const folderCreated = useRef(false);
  const focusAfterDrawer = useRef(false);
  const settingsFromDrawer = useRef(false);
  const searchAfterClose = useRef(false);
  const rowAfterClose = useRef<number>(undefined);
  const readAttempt = useRef(false);
  const submitting = useRef(new Set<number>());

  useEffect(() => {
    const breakpoint = window.matchMedia(drawerScreen);
    function closeAtDesktop(event: MediaQueryListEvent) {
      if (!event.matches) setDrawerOpen(false);
    }
    breakpoint.addEventListener("change", closeAtDesktop);
    return () => breakpoint.removeEventListener("change", closeAtDesktop);
  }, []);

  useLayoutEffect(() => {
    locationRef.current = { folder, messageId, filters };
  }, [folder, messageId, filters]);

  function findRow(id?: number) {
    return id === undefined
      ? null
      : list.current?.querySelector<HTMLAnchorElement>(`[data-message-link="${id}"]`);
  }

  const priorRoute = useRef({ folder, messageId });
  useLayoutEffect(() => {
    const previous = priorRoute.current;
    priorRoute.current = { folder, messageId };
    if (previous.folder !== folder || previous.messageId !== messageId) readAttempt.current = false;
    if (messageId || (previous.folder === folder && previous.messageId === undefined)) return;

    if (searchAfterClose.current) {
      searchAfterClose.current = false;
      searchInput.current?.focus({ preventScroll: true });
    } else if (previous.folder !== folder) {
      listHeading.current?.focus({ preventScroll: true });
    } else {
      const next = rowAfterClose.current;
      rowAfterClose.current = undefined;
      const target = findRow(next ?? previous.messageId);
      (target ?? listHeading.current)?.focus({ preventScroll: true });
      if (next !== undefined) target?.scrollIntoView({ block: "nearest" });
    }
  }, [folder, messageId]);

  const updateMessage = useCallback(
    async (id: number, change: MessageChange) => {
      if (submitting.current.has(id)) return;
      submitting.current.add(id);
      setNotice(undefined);
      try {
        await mutateMessage({ id, change });
        const current = locationRef.current;
        if (
          current.messageId === id &&
          !folderStillMatches(
            current.folder,
            change,
            queryClient.getQueryData<MessageDetail>(messageKey(id)),
          )
        ) {
          navigate({ folder: current.folder, filters: current.filters }, true);
        }
      } catch (error) {
        setNotice({ id, change, error });
      } finally {
        submitting.current.delete(id);
      }
    },
    [mutateMessage, navigate, queryClient],
  );

  useEffect(() => {
    if (
      !detail ||
      detail.id !== messageId ||
      detail.status !== "ready" ||
      readAttempt.current ||
      pendingChanges.has(detail.id)
    )
      return;
    readAttempt.current = true;
    if (!detail.read) void updateMessage(detail.id, { action: "read", value: true });
  }, [detail, messageId, pendingChanges, updateMessage]);

  function submitChange(id: number, change: MessageChange) {
    if (!pendingChanges.has(id)) void updateMessage(id, change);
  }

  function openFolder(id: string) {
    focusAfterDrawer.current = true;
    setDrawerOpen(false);
    if (id === folder && !messageId) listHeading.current?.focus({ preventScroll: true });
    navigate({ folder: id, filters });
  }

  function openMessage(id: number) {
    navigate({ folder, filters, messageId: id });
  }

  function closeReader() {
    navigate({ folder, filters }, true);
  }

  function focusSearch() {
    if (messageId && window.matchMedia(compactScreen).matches) {
      searchAfterClose.current = true;
      closeReader();
    } else {
      searchInput.current?.focus({ preventScroll: true });
    }
  }

  function applyFilters(next: MailFilters) {
    navigate({ ...location, filters: next }, true);
  }

  function clearFilters() {
    if (messageId && window.matchMedia(compactScreen).matches) {
      searchAfterClose.current = true;
      navigate({ folder, filters: {} }, true);
    } else {
      applyFilters({});
      focusSearch();
    }
  }

  function filterByRecipient(recipient: string) {
    if (messageId) searchAfterClose.current = true;
    else searchInput.current?.focus({ preventScroll: true });
    navigate({ folder, filters: { ...filters, recipient } }, true);
  }

  function focusAdjacent(step: number) {
    if (items.length === 0) return;
    const active = document.activeElement?.closest<HTMLElement>("[data-message-link]");
    const from = active ? Number(active.dataset.messageLink) : messageId;
    const index = items.findIndex((item) => item.id === from);
    const next =
      index < 0
        ? step > 0
          ? 0
          : items.length - 1
        : Math.max(0, Math.min(items.length - 1, index + step));
    const id = items[next].id;
    if (messageId && window.matchMedia(compactScreen).matches) {
      rowAfterClose.current = id;
      closeReader();
    } else {
      findRow(id)?.focus({ preventScroll: true });
      findRow(id)?.scrollIntoView({ block: "nearest" });
    }
  }

  const refreshing = messages.isFetching || message.isFetching || folders.isFetching;
  function refreshMailbox() {
    if (!messages.isFetching) void messages.refetch();
    if (messageId && !message.isFetching) void message.refetch();
    if (!folders.isFetching) void folders.refetch();
  }

  function openCreateFolder() {
    setDrawerOpen(false);
    folderCreated.current = false;
    setFolderError(undefined);
    setFolderName("");
    setFolderDialogOpen(true);
  }

  function openSettings() {
    settingsFromDrawer.current = drawerOpen;
    setDrawerOpen(false);
    setSettingsOpen(true);
    if (!settings.save.isPending && !settings.query.isFetching) void settings.query.refetch();
  }

  const commands: MailCommand[] = [
    {
      id: "search",
      title: t("actions.search"),
      icon: <Search />,
      keys: "/",
      focusManaged: true,
      act: focusSearch,
    },
    ...allFolders.map(({ id, name, icon: Icon }) => ({
      id: `view-${id}`,
      title: t("actions.goTo", { folder: name }),
      icon: <Icon />,
      focusManaged: true,
      act: () => openFolder(id),
    })),
    {
      id: "new-folder",
      title: t("folders.new"),
      icon: <Plus />,
      focusManaged: true,
      act: openCreateFolder,
    },
    { id: "refresh", title: t("actions.refresh"), icon: <RefreshCw />, act: refreshMailbox },
    {
      id: "toggle-unread",
      title: filters.unread ? t("actions.all") : t("actions.unread"),
      icon: <Inbox />,
      act: () => applyFilters({ ...filters, unread: filters.unread ? undefined : true }),
    },
  ];

  if (messageId) {
    commands.push({
      id: "back",
      title: t("actions.back"),
      icon: <ArrowLeft />,
      focusManaged: true,
      act: closeReader,
    });
  }
  if (detail && !pendingChanges.has(detail.id)) {
    for (const [id, action] of Object.entries(messageActions(detail, t))) {
      commands.push({
        id,
        title: action.label,
        icon: <action.icon />,
        act: () => submitChange(detail.id, action.change),
      });
    }
    for (const destination of moveDestinations(detail, folders.data ?? [], t)) {
      commands.push({
        id: `move-${destination.id}`,
        title: t("actions.moveTo", { folder: destination.name }),
        icon: <ArrowUpRight />,
        act: () => submitChange(detail.id, { action: "move", folder: destination.id }),
      });
    }
  }
  if (!signingOut)
    commands.push({ id: "logout", title: t("session.signOut"), icon: <LogOut />, act: onLogout });

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      const target = event.target;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        settingsOpen ||
        (target instanceof Element && target.closest("[data-mail-reader-dialog]"))
      )
        return;
      const key = event.key.toLowerCase();
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        key === "k" &&
        !drawerOpen &&
        !folderDialogOpen
      ) {
        event.preventDefault();
        setCommandsOpen(!commandsOpen);
        return;
      }
      if (
        commandsOpen ||
        folderDialogOpen ||
        drawerOpen ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable], [role='dialog'], [role='menu']")
      )
        return;
      if (key === "/" || key === "j" || key === "k") {
        event.preventDefault();
        if (key === "/") focusSearch();
        else focusAdjacent(key === "j" ? 1 : -1);
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  function folderLink({ id, name, icon: Icon }: FolderItem) {
    return (
      <a
        key={id}
        href={mailHref({ folder: id, filters })}
        className="mail-nav-link"
        aria-current={folder === id ? "page" : undefined}
        onClick={(event) => activateMailLink(event, () => openFolder(id))}
        title={name}
      >
        <Icon size={16} aria-hidden="true" />
        <span>{name}</span>
      </a>
    );
  }

  function renderNavigation(inDrawer = false) {
    return (
      <>
        <nav className="mail-navigation" aria-label={t("folders.navigation")}>
          <div className="mail-nav-section">{builtInFolders.map(folderLink)}</div>
          <div className="mail-nav-section">
            <div className="mail-nav-heading">
              <h2>{t("folders.custom")}</h2>
              <IconButton
                ref={inDrawer ? undefined : folderTrigger}
                label={t("folders.new")}
                onClick={openCreateFolder}
              >
                <Plus />
              </IconButton>
            </div>
            {customFolders.map(folderLink)}
            {folders.isError && (
              <div role="alert" className="mail-folder-error">
                <p>{t("folders.loadFailed")}</p>
                <Button size="sm" variant="ghost" onClick={() => void folders.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            )}
          </div>
        </nav>
        <div className="mail-nav-footer">
          <Button
            ref={inDrawer ? undefined : settingsTrigger}
            variant="ghost"
            size="sm"
            aria-haspopup="dialog"
            onClick={openSettings}
          >
            <Settings /> {t("settings.title")}
          </Button>
          <Button variant="ghost" size="sm" disabled={signingOut} onClick={onLogout}>
            <LogOut /> {signingOut ? t("session.signingOut") : t("session.signOut")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <div className="mailbox" data-reader-open={Boolean(messageId)}>
      <header className="mail-app-bar">
        <div className="mail-app-brand">
          <Dialog.Root
            open={drawerOpen}
            onOpenChange={(open) => {
              if (open) {
                focusAfterDrawer.current = false;
                settingsFromDrawer.current = false;
              }
              setDrawerOpen(open);
            }}
          >
            <Dialog.Trigger
              className="mail-mobile-nav"
              render={
                <IconButton ref={drawerTrigger} label={t("folders.open")}>
                  <Menu />
                </IconButton>
              }
            />
            <Dialog.Portal>
              <Dialog.Backdrop className="mail-overlay" />
              <Dialog.Popup
                className="mail-drawer"
                finalFocus={() => {
                  if (settingsFromDrawer.current) return false;
                  return focusAfterDrawer.current ? listHeading.current : true;
                }}
              >
                <div className="mail-drawer-header">
                  <Dialog.Title className="mail-brand">
                    <img src="/icons/rookery.svg" width="27" height="27" alt="" />
                    Rookery
                  </Dialog.Title>
                  <Dialog.Close
                    render={
                      <IconButton label={t("folders.close")}>
                        <X />
                      </IconButton>
                    }
                  />
                </div>
                {renderNavigation(true)}
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
          <img src="/icons/rookery.svg" width="27" height="27" alt="" />
          <span>Rookery</span>
        </div>
        <Button
          className="mail-commands-trigger"
          variant="outline"
          size="sm"
          aria-label={t("commands.open")}
          aria-keyshortcuts={useCommandKey ? "Meta+K" : "Control+K"}
          onClick={() => setCommandsOpen(true)}
        >
          <Command />
          <span>{t("commands.title")}</span>
          <kbd>{useCommandKey ? "⌘ K" : "Ctrl K"}</kbd>
        </Button>
      </header>
      <aside className="mail-sidebar">{renderNavigation()}</aside>
      <main className="mail-workspace">
        <section className="mail-list" aria-labelledby="mail-folder-title" aria-keyshortcuts="J K">
          <div className="mail-list-header">
            <div className="mail-folder-bar">
              <h1 ref={listHeading} id="mail-folder-title" tabIndex={-1}>
                {folderInfo?.name ?? t("folders.folder")}
              </h1>
              <IconButton
                label={t("actions.refresh")}
                disabled={refreshing}
                onClick={refreshMailbox}
              >
                <RefreshCw className={refreshing ? "mail-spinner" : undefined} />
              </IconButton>
            </div>
            <MailFiltersForm
              folder={folder}
              filters={filters}
              searchInput={searchInput}
              onApply={applyFilters}
            />
          </div>
          <MessageList
            location={location}
            items={items}
            pending={messages.isPending}
            hasData={Boolean(messages.data)}
            fetchingNext={messages.isFetchingNextPage}
            nextPage={messages.hasNextPage}
            error={
              messages.isError && !messages.isFetchNextPageError
                ? requestError(t, messages.error)
                : null
            }
            pageError={messages.isFetchNextPageError ? requestError(t, messages.error) : null}
            emptyDescription={folderEmpty}
            emptyIcon={<FolderIcon />}
            pendingChanges={pendingChanges}
            list={list}
            listHeading={listHeading}
            onOpen={openMessage}
            onRecipientFilter={filterByRecipient}
            onStar={(id, value) => submitChange(id, { action: "star", value })}
            onNextPage={() => {
              if (!messages.isFetching) void messages.fetchNextPage();
            }}
            onRetry={() => void messages.refetch()}
            onClearFilters={clearFilters}
          />
        </section>
        {(messageId !== undefined || items.length > 0) && (
          <MailReader
            messageId={messageId}
            message={detail}
            error={message.isError ? requestError(t, message.error) : null}
            fetching={message.isFetching}
            autoLoadRemote={settings.autoLoadRemote}
            folders={folders.data ?? []}
            pending={messageId !== undefined && pendingChanges.has(messageId)}
            onClose={closeReader}
            onChange={submitChange}
            onRecipientFilter={filterByRecipient}
            refresh={() => void message.refetch()}
          />
        )}
      </main>
      <CommandDialog open={commandsOpen} onOpenChange={setCommandsOpen} commands={commands} />
      <MailSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        finalFocus={() =>
          settingsTrigger.current?.getClientRects().length
            ? settingsTrigger.current
            : drawerTrigger.current
        }
      />
      <Dialog.Root
        open={folderDialogOpen}
        onOpenChange={(open, details) => {
          if (!open && createFolder.isPending) details.cancel();
          else setFolderDialogOpen(open);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="mail-overlay" />
          <Dialog.Viewport className="mail-overlay-viewport">
            <Dialog.Popup
              className="mail-dialog mail-create-dialog"
              initialFocus={folderInput}
              finalFocus={() => {
                if (drawerOpen) return false;
                if (folderCreated.current) return listHeading.current;
                return drawerTrigger.current?.getClientRects().length
                  ? drawerTrigger.current
                  : folderTrigger.current;
              }}
            >
              <Dialog.Title className="mail-dialog-title">{t("folders.new")}</Dialog.Title>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (createFolder.isPending) return;
                  const name = folderName.trim();
                  if (!name) {
                    setFolderError("empty");
                    folderInput.current?.focus();
                    return;
                  }
                  setFolderError(undefined);
                  try {
                    const created = await createFolder.mutateAsync(name);
                    folderCreated.current = true;
                    setFolderDialogOpen(false);
                    openFolder(String(created.id));
                  } catch (error) {
                    setFolderError({ error });
                  }
                }}
              >
                <label htmlFor="mail-new-folder-name">{t("folders.name")}</label>
                <Input
                  id="mail-new-folder-name"
                  ref={folderInput}
                  value={folderName}
                  readOnly={createFolder.isPending}
                  aria-invalid={Boolean(folderError)}
                  aria-describedby={folderError ? "mail-new-folder-error" : undefined}
                  onChange={(event) => {
                    setFolderName(event.target.value);
                    setFolderError(undefined);
                  }}
                />
                {folderError && (
                  <p id="mail-new-folder-error" className="mail-inline-error" role="alert">
                    {folderError === "empty"
                      ? t("folders.missingName")
                      : requestError(t, folderError.error)}
                  </p>
                )}
                <div className="mail-dialog-actions">
                  <Dialog.Close
                    render={
                      <Button size="sm" variant="outline" disabled={createFolder.isPending}>
                        {t("common.cancel")}
                      </Button>
                    }
                  />
                  <Button size="sm" type="submit" disabled={createFolder.isPending}>
                    {createFolder.isPending ? t("folders.creating") : t("folders.create")}
                  </Button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
      {notice && (
        <div className="mail-notice">
          <CircleAlert size={16} aria-hidden="true" />
          <p role="alert">
            <strong>{t("messages.changeFailed")}</strong> {requestError(t, notice.error)}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => submitChange(notice.id, notice.change)}
          >
            {t("common.retry")}
          </Button>
          <IconButton label={t("common.dismiss")} onClick={() => setNotice(undefined)}>
            <X />
          </IconButton>
        </div>
      )}
    </div>
  );
}
