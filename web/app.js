const byId = (id) => document.getElementById(id);
const entry = byId("entry");
const loginForm = byId("login-form");
const password = byId("password");
const app = byId("mail-app");
const workspace = byId("workspace");
const navigation = byId("navigation");
const navigationToggle = byId("toggle-navigation");
const search = byId("search");
const recipient = byId("recipient");
const unread = byId("unread");
const listScroll = byId("list-scroll");
const messages = byId("messages");
const closeReader = byId("close-reader");
const folderDialog = byId("folder-dialog");
const folderForm = byId("folder-form");
const folderName = byId("folder-name");
const refreshButton = byId("refresh");
const notification = byId("notification");

const pageSize = 50;
const mailboxFolders = [
  { id: "inbox", name: "Inbox", icon: "inbox", empty: "New messages will appear here." },
  { id: "starred", name: "Starred", icon: "star", empty: "Star a message to keep it here." },
  { id: "trash", name: "Trash", icon: "trash", empty: "Messages you move to Trash will appear here." },
];

const state = {
  account: 0,
  authenticated: false,
  folder: null,
  selectedId: null,
  filters: { query: "", recipient: "", unread: false },
  folders: [],
  foldersRequest: null,
  items: [],
  next: null,
  listRequest: null,
  listError: null,
  pageError: null,
  loaded: false,
  detail: null,
  detailRequest: null,
  detailError: null,
  bodyMode: "html",
  searchTimer: null,
  mutating: new Set(),
  deferredRead: null,
};

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const shortTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const fileBytes = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function icon(name, extraClass) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.classList.add("icon");
  if (extraClass) svg.classList.add(extraClass);
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function button(label, action, iconName) {
  const control = element("button", iconName ? "icon-button" : "button");
  control.type = "button";
  if (iconName) {
    control.setAttribute("aria-label", label);
    control.title = label;
    control.append(icon(iconName, iconName === "star" ? "star-icon" : undefined));
  } else {
    control.textContent = label;
  }
  control.addEventListener("click", action);
  return control;
}

function setPane(node, title, description, iconName, action) {
  const children = [];
  if (iconName) {
    const graphic = element("span", "state-icon");
    graphic.append(icon(iconName));
    children.push(graphic);
  }
  children.push(element("p", "state-title", title));
  if (description) children.push(element("p", "state-description", description));
  if (action) children.push(button(action.label, action.run));
  node.replaceChildren(...children);
  node.hidden = false;
}

function setFieldError(field, errorNode, message) {
  errorNode.textContent = message;
  errorNode.hidden = !message;
  if (message) field.setAttribute("aria-invalid", "true");
  else field.removeAttribute("aria-invalid");
}

function notify(message) {
  byId("notification-message").textContent = message;
  notification.hidden = !message;
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { body, signal } = {}) {
  const account = state.account;
  const options = { signal, cache: "no-store" };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, options);
  if (response.status === 204) return null;

  const result = await response.json().catch(() => null);
  if (response.ok && result !== null) return result;
  if (response.status === 401 && state.authenticated && account === state.account) {
    showLogin("Your session expired. Sign in again.");
  }
  throw new ApiError(result?.error || `Request failed (${response.status}).`, response.status);
}

function errorText(error) {
  return error instanceof ApiError ? error.message : "Check your connection and try again.";
}

async function checkSession() {
  byId("session-state").hidden = false;
  byId("session-message").textContent = "Checking session…";
  byId("retry-session").hidden = true;
  try {
    const session = await request("/session");
    if (session.authenticated) showInbox();
    else showLogin();
  } catch (error) {
    byId("session-message").textContent = `Couldn’t check your session. ${errorText(error)}`;
    byId("retry-session").hidden = false;
  }
}

function showLogin(message = "") {
  state.account += 1;
  state.authenticated = false;
  state.foldersRequest?.abort();
  clearTimeout(state.searchTimer);
  stopListRequest();
  stopDetailRequest();
  if (folderDialog.open) folderDialog.close();
  setNavigation(false);
  notify("");
  state.items = [];
  state.folders = [];
  state.selectedId = null;
  state.detail = null;
  state.deferredRead = null;
  state.mutating.clear();
  for (const id of ["messages", "custom-folders", "message-actions", "message-title",
    "message-metadata", "message-body", "attachments", "folder-title"]) {
    byId(id).replaceChildren();
  }
  search.value = "";
  recipient.value = "";
  folderForm.reset();
  app.hidden = true;
  entry.hidden = false;
  byId("session-state").hidden = true;
  loginForm.hidden = false;
  password.value = "";
  setFieldError(password, byId("login-error"), message);
  password.focus();
}

function showInbox() {
  state.account += 1;
  state.authenticated = true;
  state.folder = null;
  state.selectedId = null;
  state.detail = null;
  state.detailError = null;
  state.deferredRead = null;
  state.folders = [];
  state.mutating.clear();
  search.value = "";
  recipient.value = "";
  unread.checked = false;
  state.filters = readFilters();
  entry.hidden = true;
  app.hidden = false;
  renderReader();
  applyRoute({ focus: true });
  void loadFolders();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = loginForm.querySelector("button[type=submit]");
  if (submit.disabled) return;
  const body = { password: password.value };
  password.readOnly = true;
  submit.disabled = true;
  submit.textContent = "Signing in…";
  setFieldError(password, byId("login-error"), "");
  try {
    await request("/login", { body });
    password.value = "";
    showInbox();
  } catch (error) {
    setFieldError(password, byId("login-error"), errorText(error));
    password.select();
  } finally {
    password.readOnly = false;
    submit.disabled = false;
    submit.textContent = "Sign in";
  }
});

byId("logout").addEventListener("click", async (event) => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await request("/logout", { body: {} });
    history.replaceState(null, "", routeHref("inbox"));
    showLogin();
  } catch (error) {
    if (state.authenticated) notify(`Couldn’t sign out. ${errorText(error)}`);
  } finally {
    control.disabled = false;
  }
});

function routeHref(folder, messageId) {
  return `#${folder}${messageId ? `/${messageId}` : ""}`;
}

function readRoute() {
  const match = location.hash.match(/^#(inbox|starred|trash|[1-9]\d*)(?:\/([1-9]\d*))?$/);
  return { folder: match?.[1] ?? "inbox", messageId: match?.[2] ?? null };
}

function navigate(folder, messageId, replace = false) {
  const href = routeHref(folder, messageId);
  if (location.hash !== href) {
    if (replace) history.replaceState(null, "", href);
    else history.pushState(null, "", href);
  }
  applyRoute({ focus: true });
}

function applyRoute({ focus }) {
  if (!state.authenticated) return;
  const { folder, messageId } = readRoute();
  const folderChanged = state.folder !== folder;
  const previousId = state.selectedId;
  const messageChanged = previousId !== messageId;
  if (!folderChanged && !messageChanged) return;

  state.folder = folder;
  state.selectedId = messageId;
  workspace.dataset.readerOpen = String(Boolean(messageId));
  if (folderChanged) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
    state.filters = readFilters();
    updateFolderSelection();
    resetList();
  }
  if (messageChanged) {
    stopDetailRequest();
    state.detail = null;
    state.detailError = null;
    state.bodyMode = "html";
    state.deferredRead = null;
    byId("reader-scroll").scrollTop = 0;
    renderReader();
    updateRowSelection();
  }

  if (messageChanged && messageId) {
    if (focus) closeReader.focus();
    void loadDetail({ focusHeading: focus, markRead: true });
  } else if (focus) {
    const previousLink = previousId && messages.querySelector(`[data-message-id="${previousId}"] .message-link`);
    (previousLink || byId("folder-title")).focus();
  }
}

function plainClick(event) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function setNavigation(open) {
  app.dataset.navigationOpen = String(open);
  navigationToggle.setAttribute("aria-expanded", String(open));
}

function updateFolderSelection() {
  for (const link of navigation.querySelectorAll("[data-folder]")) {
    if (link.dataset.folder === state.folder) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const folder = [...mailboxFolders, ...state.folders].find((item) => String(item.id) === state.folder);
  byId("folder-title").textContent = folder?.name ?? "Folder";
}

function folderLink(folder) {
  const link = element("a", "nav-link");
  link.href = routeHref(folder.id);
  link.dataset.folder = String(folder.id);
  link.title = folder.name;
  link.append(icon(folder.icon || "folder"), element("span", "", folder.name));
  link.addEventListener("click", (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    setNavigation(false);
    navigate(String(folder.id));
    byId("folder-title").focus();
  });
  return link;
}

function renderFolders() {
  const custom = byId("custom-folders");
  const focused = custom.contains(document.activeElement) ? document.activeElement.dataset.folder : null;
  custom.replaceChildren(...state.folders.map(folderLink));
  updateFolderSelection();
  if (focused) custom.querySelector(`[data-folder="${focused}"]`)?.focus({ preventScroll: true });
  renderMessageActions();
}

async function loadFolders() {
  state.foldersRequest?.abort();
  const controller = new AbortController();
  const status = byId("folder-status");
  state.foldersRequest = controller;
  status.hidden = true;
  try {
    const folders = await request("/folders", { signal: controller.signal });
    if (state.foldersRequest !== controller || controller.signal.aborted) return;
    state.folders = folders;
    renderFolders();
  } catch (error) {
    if (controller.signal.aborted) return;
    status.replaceChildren(element("p", "", "Couldn’t load folders."), button("Try again", loadFolders));
    status.hidden = false;
  } finally {
    if (state.foldersRequest === controller) state.foldersRequest = null;
  }
}

function readFilters() {
  return { query: search.value.trim(), recipient: recipient.value.trim(), unread: unread.checked };
}

function commitFilters() {
  clearTimeout(state.searchTimer);
  state.searchTimer = null;
  if (!state.authenticated) return;
  const filters = readFilters();
  const changed = Object.keys(filters).some((key) => filters[key] !== state.filters[key]);
  state.filters = filters;
  if (changed) resetList();
}

function clearFilters() {
  search.value = "";
  recipient.value = "";
  unread.checked = false;
  commitFilters();
  search.focus();
}

function stopListRequest() {
  state.listRequest?.controller.abort();
  state.listRequest = null;
}

function resetList() {
  listScroll.scrollTop = 0;
  state.items = [];
  state.next = null;
  state.loaded = false;
  void loadList();
}

async function loadList(before = null) {
  stopListRequest();
  const controller = new AbortController();
  const current = { controller, before };
  state.listRequest = current;
  state.listError = null;
  state.pageError = null;
  renderList();

  const { query, recipient: address, unread: onlyUnread } = state.filters;
  const params = new URLSearchParams({ folder: state.folder });
  if (query) params.set("q", query);
  if (address) params.set("recipient", address);
  if (onlyUnread) params.set("unread", "true");
  if (before) params.set("before", before);

  try {
    const incoming = await request(`/messages?${params}`, { signal: controller.signal });
    if (state.listRequest !== current) return;
    state.items = before ? [...state.items, ...incoming] : incoming;
    state.next = incoming.length === pageSize ? String(incoming.at(-1).id) : null;
    state.loaded = true;
  } catch (error) {
    if (state.listRequest !== current) return;
    if (before) state.pageError = errorText(error);
    else state.listError = errorText(error);
  } finally {
    if (state.listRequest === current) {
      state.listRequest = null;
      renderList();
    }
  }
}

function messageTime(timestamp, short) {
  const time = element("time", short ? "row-date" : "");
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.valueOf())) return time;
  const formatted = fullDate.format(date);
  const today = date.toDateString() === new Date().toDateString();
  time.dateTime = date.toISOString();
  time.title = formatted;
  time.textContent = short ? (today ? shortTime : shortDate).format(date) : formatted;
  return time;
}

function starButton(message, className = "") {
  const id = String(message.id);
  const control = button("Star message", () => mutate(id, { action: "star", value: !message.starred }), "star");
  control.title = message.starred ? "Remove star" : "Star message";
  control.setAttribute("aria-pressed", String(message.starred));
  if (state.mutating.has(id)) control.setAttribute("aria-disabled", "true");
  control.dataset.control = "star";
  if (className) control.classList.add(className);
  return control;
}

function subject(message) {
  return message.subject || "(No subject)";
}

function messageRow(message) {
  const id = String(message.id);
  const row = element("li", "message-row");
  row.dataset.messageId = id;
  row.classList.toggle("is-unread", !message.read);
  const link = element("a", "message-link");
  link.href = routeHref(state.folder, id);
  link.dataset.control = "open";
  const dot = element("span", "unread-dot");
  dot.setAttribute("aria-hidden", "true");
  const sender = element("span", "row-sender", message.sender || "Unknown sender");
  const rowSubject = element("span", "row-subject", subject(message));
  rowSubject.title = subject(message);
  if (!message.read) link.setAttribute("aria-label", `Unread message from ${sender.textContent}: ${subject(message)}`);
  link.append(dot, sender, messageTime(message.received_at, true), rowSubject);
  link.addEventListener("click", (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    navigate(state.folder, id);
  });
  row.append(link, starButton(message, "row-star"));
  return row;
}

function updateRowSelection() {
  for (const row of messages.children) {
    const selected = row.dataset.messageId === state.selectedId;
    row.classList.toggle("is-selected", selected);
    if (selected) row.firstElementChild.setAttribute("aria-current", "true");
    else row.firstElementChild.removeAttribute("aria-current");
  }
  workspace.dataset.empty = String(state.loaded && !state.selectedId && state.items.length === 0);
}

function renderList() {
  const focused = document.activeElement;
  const focusedRow = messages.contains(focused) ? focused.closest("[data-message-id]") : null;
  const restoreFocus = focusedRow && `[data-message-id="${focusedRow.dataset.messageId}"] [data-control="${focused.dataset.control}"]`;
  messages.replaceChildren(...state.items.map(messageRow));
  updateRowSelection();

  const loading = Boolean(state.listRequest);
  listScroll.setAttribute("aria-busy", String(loading));
  refreshButton.classList.toggle("refreshing", loading);
  refreshButton.disabled = loading;
  const status = byId("list-state");
  status.hidden = true;
  if (state.listError) {
    setPane(status, "Couldn’t load messages", state.listError, "alert", { label: "Try again", run: () => loadList() });
  } else if (state.items.length === 0 && loading) {
    setPane(status, "Loading messages…", null, "clock");
  } else if (state.items.length === 0) {
    const filtered = Boolean(state.filters.query || state.filters.recipient || state.filters.unread);
    const folder = mailboxFolders.find((item) => item.id === state.folder);
    setPane(
      status,
      filtered ? "No matching messages" : "No messages",
      filtered ? "Change your search or filters." : folder?.empty ?? "Messages you move to this folder will appear here.",
      filtered ? "search" : folder?.icon ?? "folder",
      filtered ? { label: "Clear filters", run: clearFilters } : null,
    );
  }

  byId("list-footer").hidden = !state.next;
  const paginationError = byId("pagination-error");
  paginationError.textContent = state.pageError || "";
  paginationError.hidden = !state.pageError;
  const loadMore = byId("load-more");
  loadMore.disabled = loading;
  loadMore.textContent = state.listRequest?.before ? "Loading…" : state.pageError ? "Try again" : "Load more";
  if (restoreFocus) {
    const restored = messages.querySelector(restoreFocus);
    const fallback = restored?.closest("li").firstElementChild ?? byId("folder-title");
    (restored && !restored.disabled ? restored : fallback).focus({ preventScroll: true });
  }
}

function stopDetailRequest() {
  state.detailRequest?.abort();
  state.detailRequest = null;
}

async function loadDetail({ focusHeading = false, markRead = false } = {}) {
  const id = state.selectedId;
  if (!id) return;
  stopDetailRequest();
  const controller = new AbortController();
  state.detailRequest = controller;
  state.detailError = null;
  if (!state.detail) renderReader();
  try {
    const message = await request(`/messages/${id}`, { signal: controller.signal });
    if (state.detailRequest !== controller) return;
    state.detail = message;
    renderReader();
    if (focusHeading && document.activeElement === closeReader) byId("message-title").focus();
    if (markRead && !message.read) {
      if (state.mutating.has(id)) state.deferredRead = id;
      else void mutate(id, { action: "read", value: true });
    }
  } catch (error) {
    if (state.detailRequest !== controller) return;
    if (state.detail) notify(`Couldn’t refresh the message. ${errorText(error)}`);
    else {
      state.detailError = errorText(error);
      renderReader();
    }
  } finally {
    if (state.detailRequest === controller) state.detailRequest = null;
  }
}

function renderReader() {
  const open = Boolean(state.selectedId);
  const placeholder = byId("reader-placeholder");
  placeholder.hidden = open;
  byId("reader-view").hidden = !open;
  if (!open) {
    byId("message-body").replaceChildren();
    return;
  }

  const status = byId("reader-status");
  const message = state.detail;
  status.hidden = Boolean(message);
  byId("message-detail").hidden = !message;
  renderMessageActions();
  if (state.detailError) {
    setPane(status, "Couldn’t open the message", state.detailError, "alert", {
      label: "Try again",
      run: () => loadDetail({ markRead: true }),
    });
  } else if (!message) {
    setPane(status, "Loading message…", null, "clock");
  } else {
    byId("message-title").textContent = subject(message);
    renderMetadata(message);
    renderBody(message);
    renderAttachments(message);
  }
}

function renderMessageActions() {
  const container = byId("message-actions");
  const message = state.detail;
  const focused = container.contains(document.activeElement) ? document.activeElement.dataset.control : null;
  container.replaceChildren();
  if (!message) return;

  const id = String(message.id);
  const busy = state.mutating.has(id);
  const star = starButton(message);
  const read = button(message.read ? "Mark as unread" : "Mark as read", () => mutate(id, {
    action: "read", value: !message.read,
  }), message.read ? "mail" : "open");
  if (busy) read.setAttribute("aria-disabled", "true");
  read.dataset.control = "read";
  container.append(star, read);

  if (message.folder === "trash") {
    const restore = button("Restore message", () => mutate(id, { action: "restore" }), "restore");
    if (busy) restore.setAttribute("aria-disabled", "true");
    restore.dataset.control = "restore";
    container.append(restore);
  } else {
    const move = element("select", "move-select");
    move.setAttribute("aria-label", "Move message to folder");
    move.dataset.control = "move";
    move.disabled = busy;
    const placeholder = new Option("Move to…", "", true, true);
    placeholder.disabled = true;
    move.add(placeholder);
    for (const folder of [mailboxFolders[0], ...state.folders]) {
      if (String(folder.id) !== String(message.folder)) move.add(new Option(folder.name, String(folder.id)));
    }
    if (move.options.length > 1) {
      move.addEventListener("change", () => mutate(id, { action: "move", folder: move.value }));
      container.append(move);
    }

    const trash = button("Move to Trash", () => mutate(id, { action: "trash" }), "trash");
    if (busy) trash.setAttribute("aria-disabled", "true");
    trash.dataset.control = "trash";
    container.append(trash);
  }

  if (focused) {
    const restored = container.querySelector(`[data-control="${focused}"]`);
    (restored && !restored.disabled ? restored : closeReader).focus({ preventScroll: true });
  }
}

function renderMetadata(message) {
  const deliveredTo = message.recipient ? element("button", "recipient-link", message.recipient) : element("span", "", "Unknown recipient");
  if (message.recipient) {
    deliveredTo.type = "button";
    deliveredTo.title = "Filter by this recipient";
    deliveredTo.addEventListener("click", () => {
      recipient.value = message.recipient;
      navigate(state.folder, null, true);
      commitFilters();
      recipient.focus();
    });
  }
  const values = [
    ["From", element("span", "", message.sender || "Unknown sender")],
    ["Delivered to", deliveredTo],
    ["Received", messageTime(message.received_at, false)],
  ];
  byId("message-metadata").replaceChildren(...values.flatMap(([label, value]) => {
    const detail = element("dd");
    detail.append(value);
    return [element("dt", "", label), detail];
  }));
}

function htmlPreview(html) {
  const frame = element("iframe", "mail-frame");
  frame.title = "HTML message body";
  frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
  frame.referrerPolicy = "no-referrer";
  // The server restricts links to explicit user navigation. The frame blocks automatic network loads.
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; base-uri 'none'; form-action 'none'"></head><body>${html}</body></html>`;
  return frame;
}

function renderBody(message) {
  const target = byId("message-body");
  target.replaceChildren();
  if (message.status !== "ready") {
    const status = element("div", "pane-state");
    status.setAttribute("role", "status");
    if (message.status === "pending") {
      setPane(status, "Processing message", "The body and attachments aren’t ready yet.", "clock", {
        label: "Refresh message", run: async (event) => {
          const control = event.currentTarget;
          control.disabled = true;
          control.textContent = "Refreshing…";
          await loadDetail();
          control.disabled = false;
          control.textContent = "Refresh message";
        },
      });
    } else {
      setPane(status, "Couldn’t process this message", "The body and attachments are unavailable.", "alert");
    }
    target.append(status);
    return;
  }

  if (message.text && message.html) {
    const formats = element("div", "message-formats");
    for (const [mode, label] of [["text", "Plain text"], ["html", "HTML"]]) {
      const control = button(label, () => {
        state.bodyMode = mode;
        renderBody(message);
        target.querySelector(`[data-format="${mode}"]`).focus();
      });
      control.dataset.format = mode;
      control.setAttribute("aria-pressed", String(state.bodyMode === mode));
      formats.append(control);
    }
    target.append(formats);
  }
  if (message.html && (state.bodyMode === "html" || !message.text)) target.append(htmlPreview(message.html));
  else if (message.text) target.append(element("div", "message-text", message.text));
  else target.append(element("p", "empty-body", "This message has no body."));
}

function attachmentSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${fileBytes.format(bytes / 1024)} KB`;
  return `${fileBytes.format(bytes / 1024 ** 2)} MB`;
}

function renderAttachments(message) {
  const items = message.attachments ?? [];
  byId("attachment-section").hidden = items.length === 0;
  byId("attachments").replaceChildren(...items.map((attachment) => {
    const item = element("li");
    const link = element("a", "attachment");
    link.href = `/api/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachment.part)}`;
    link.download = "";
    const text = element("span");
    text.append(element("span", "attachment-name", attachment.name), element("span", "attachment-size", attachmentSize(attachment.size)));
    link.append(icon("clip"), text, icon("download"));
    item.append(link);
    return item;
  }));
}

function patchMessage(message, update) {
  if (update.action === "read") message.read = update.value;
  if (update.action === "star") message.starred = update.value;
  if (update.action === "move") message.folder = update.folder;
  if (update.action === "trash") message.folder = "trash";
}

function belongsInList(message, update) {
  if (state.filters.unread && message.read) return false;
  if (state.folder === "starred") return message.starred && message.folder !== "trash";
  if (update.action === "restore" && state.folder === "trash") return false;
  return String(message.folder) === state.folder;
}

async function mutate(id, update) {
  if (state.mutating.has(id)) return;
  const account = state.account;
  state.mutating.add(id);
  renderList();
  renderMessageActions();
  try {
    await request(`/messages/${id}`, { body: update });
    if (account !== state.account) return;
    const item = state.items.find((message) => String(message.id) === id);
    if (item) {
      patchMessage(item, update);
      if (!belongsInList(item, update)) state.items = state.items.filter((message) => message !== item);
    }

    if (state.selectedId === id) {
      if (state.detail) patchMessage(state.detail, update);
      const moving = ["move", "trash", "restore"].includes(update.action);
      if (moving && (!state.detail || !belongsInList(state.detail, update))) navigate(state.folder, null, true);
      else if (state.detailRequest || update.action === "restore") void loadDetail();
    }
    if (state.listRequest) void loadList(state.listRequest.before);
  } catch (error) {
    if (account === state.account) notify(`Couldn’t update the message. ${errorText(error)}`);
  } finally {
    if (account === state.account) {
      state.mutating.delete(id);
      renderList();
      renderMessageActions();
      if (state.deferredRead === id) {
        state.deferredRead = null;
        if (state.detail && !state.detail.read) void mutate(id, { action: "read", value: true });
      }
    }
  }
}

function openFolderDialog() {
  folderForm.reset();
  setFieldError(folderName, byId("new-folder-error"), "");
  folderDialog.showModal();
}

folderForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = folderForm.querySelector("button[type=submit]");
  const cancel = byId("cancel-folder");
  if (submit.disabled) return;
  const name = folderName.value.trim();
  if (!name) {
    setFieldError(folderName, byId("new-folder-error"), "Enter a folder name.");
    folderName.focus();
    return;
  }

  const account = state.account;
  submit.disabled = true;
  cancel.disabled = true;
  folderName.readOnly = true;
  submit.textContent = "Creating…";
  setFieldError(folderName, byId("new-folder-error"), "");
  try {
    const folder = await request("/folders", { body: { name } });
    if (account !== state.account) return;
    state.foldersRequest?.abort();
    state.folders = [...state.folders.filter((item) => item.id !== folder.id), folder];
    renderFolders();
    folderDialog.close();
    setNavigation(false);
    navigate(String(folder.id));
    void loadFolders();
  } catch (error) {
    if (account === state.account) setFieldError(folderName, byId("new-folder-error"), errorText(error));
  } finally {
    folderName.readOnly = false;
    submit.disabled = false;
    cancel.disabled = false;
    submit.textContent = "Create folder";
  }
});

for (const input of [search, recipient]) {
  input.addEventListener("input", (event) => {
    if (event.isComposing) return;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(commitFilters, 220);
  });
}

byId("message-filters").addEventListener("submit", (event) => {
  event.preventDefault();
  commitFilters();
});
unread.addEventListener("change", commitFilters);
refreshButton.addEventListener("click", () => {
  commitFilters();
  if (!state.listRequest) void loadList();
  if (state.selectedId) void loadDetail();
  void loadFolders();
});
byId("load-more").addEventListener("click", () => {
  commitFilters();
  if (state.next && !state.listRequest) void loadList(state.next);
});
closeReader.addEventListener("click", () => navigate(state.folder, null, true));
byId("retry-session").addEventListener("click", checkSession);
byId("new-folder").addEventListener("click", openFolderDialog);
byId("cancel-folder").addEventListener("click", () => folderDialog.close());
folderDialog.addEventListener("cancel", (event) => {
  if (byId("cancel-folder").disabled) event.preventDefault();
});
password.addEventListener("input", () => setFieldError(password, byId("login-error"), ""));
folderName.addEventListener("input", () => setFieldError(folderName, byId("new-folder-error"), ""));
byId("close-notification").addEventListener("click", () => notify(""));
navigationToggle.addEventListener("click", () => setNavigation(app.dataset.navigationOpen !== "true"));
document.addEventListener("click", (event) => {
  if (app.dataset.navigationOpen !== "true" || folderDialog.open) return;
  if (!byId("sidebar").contains(event.target) && !navigationToggle.contains(event.target)) setNavigation(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && app.dataset.navigationOpen === "true" && !folderDialog.open) {
    setNavigation(false);
    navigationToggle.focus();
  }
});
window.addEventListener("hashchange", () => applyRoute({ focus: true }));
window.addEventListener("popstate", () => applyRoute({ focus: true }));

byId("mailbox-folders").replaceChildren(...mailboxFolders.map(folderLink));
setPane(byId("reader-placeholder"), "Select a message", null, "mail");
void checkSession();

if (window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((error) => {
    console.warn("Could not register the Rookery service worker.", error);
  });
}
