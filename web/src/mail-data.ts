import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { request } from "./api";

export type MailFilters = {
  q?: string;
  recipient?: string;
  unread?: boolean;
};

export interface MailLocation {
  folder: string;
  messageId?: number;
  filters?: MailFilters;
}

export interface MessageSummary {
  id: number;
  sender: string;
  recipient: string;
  subject: string;
  received_at: number;
  read: boolean;
  starred: boolean;
  folder: string;
  status: string;
}

export interface AttachmentSummary {
  part: number;
  name: string;
  size: number;
}

export interface ExternalResource {
  kind: "image" | "stylesheet" | "font";
  url: string;
}

export interface MessageDetail extends MessageSummary {
  text: string | null;
  has_html: boolean;
  external_resources: ExternalResource[];
  attachments: AttachmentSummary[];
}

export interface Folder {
  id: number;
  name: string;
}

export type MessageChange =
  | { action: "read"; value: boolean }
  | { action: "star"; value: boolean }
  | { action: "move"; folder: string }
  | { action: "trash" }
  | { action: "restore" };

interface ChangeRequest {
  id: number;
  change: MessageChange;
}

interface ChangeSource {
  summary?: MessageSummary;
}

interface MessagePage {
  messages: MessageSummary[];
  next: number | undefined;
}

type MessagePages = InfiniteData<MessagePage, number | null>;

const PAGE_SIZE = 50;
const foldersKey = ["folders"] as const;
const listsKey = ["messages"] as const;
const changeKey = ["change-message"] as const;

const listKey = (folder: string, filters: MailFilters) => [...listsKey, folder, filters] as const;
export const messageKey = (id: number | undefined) => ["message", id] as const;

function messagePath(id: number) {
  return `/api/messages/${id}`;
}

function isOptimistic(change: MessageChange) {
  return change.action === "read" || change.action === "star";
}

function applyChange<T extends MessageSummary>(message: T, change: MessageChange): T {
  switch (change.action) {
    case "read":
      return { ...message, read: change.value };
    case "star":
      return { ...message, starred: change.value };
    case "move":
      return { ...message, folder: change.folder };
    case "trash":
      return { ...message, folder: "trash" };
    case "restore":
      // The server retains the previous folder while a message is in Trash.
      return message;
  }
}

function belongsToView(message: MessageSummary, folder: string, filters: MailFilters) {
  if (filters.unread !== undefined && filters.unread === message.read) return false;
  if (filters.recipient && message.recipient.toLowerCase() !== filters.recipient.toLowerCase())
    return false;
  if (folder === "starred") return message.starred && message.folder !== "trash";
  return message.folder === folder;
}

/** Apply one change without changing the server's page boundaries. */
export function projectMessageChange(
  data: MessagePages,
  folder: string,
  filters: MailFilters,
  { id, change }: ChangeRequest,
  source: ChangeSource,
): MessagePages {
  let pageIndex = data.pages.findIndex(({ messages }) => messages.some((item) => item.id === id));
  const existing = data.pages[pageIndex]?.messages.find((item) => item.id === id);
  // Search also uses server-only fields. An existing result has already passed that filter.
  const candidate = existing ?? (filters.q ? undefined : source.summary);
  if (!candidate) return data;

  const changed = change.action === "restore" ? undefined : applyChange(candidate, change);
  const member = changed && belongsToView(changed, folder, filters) ? changed : undefined;
  if (!existing) {
    if (!member) return data;
    pageIndex = data.pages.findIndex(({ next }) => next === undefined || id >= next);
  }
  if (pageIndex === -1) return data;

  const pages = data.pages.slice();
  const page = pages[pageIndex];
  const messages = page.messages.filter((message) => message.id !== id);
  if (member) {
    messages.push(member);
    messages.sort((left, right) => right.id - left.id);
  }
  pages[pageIndex] = { ...page, messages };
  return { ...data, pages };
}

function cachedSummary(client: QueryClient, id: number): MessageSummary | undefined {
  const detail = client.getQueryData<MessageDetail>(messageKey(id));
  if (detail) {
    const {
      text: _text,
      has_html: _hasHtml,
      external_resources: _externalResources,
      attachments: _attachments,
      ...summary
    } = detail;
    return summary;
  }

  for (const [, data] of client.getQueriesData<MessagePages>({ queryKey: listsKey })) {
    for (const page of data?.pages ?? []) {
      const found = page.messages.find((message) => message.id === id);
      if (found) return found;
    }
  }
}

function usePendingChanges() {
  return useMutationState({
    filters: { mutationKey: changeKey, status: "pending" },
    select: ({ state }) => ({
      request: state.variables as ChangeRequest,
      source: state.context as ChangeSource | undefined,
    }),
  });
}

export function usePendingMessageIds(): ReadonlySet<number> {
  const changes = usePendingChanges();
  return useMemo(() => new Set(changes.map(({ request }) => request.id)), [changes]);
}

export function useFolders() {
  return useQuery({
    queryKey: foldersKey,
    queryFn: ({ signal }) => request<Folder[]>("/api/folders", { signal }),
  });
}

export function useMessages(folder: string, filters: MailFilters = {}) {
  const q = filters.q?.trim() || undefined;
  const recipient = filters.recipient?.trim() || undefined;
  const { unread } = filters;
  const key = listKey(folder, { q, recipient, unread });
  const pending = usePendingChanges();
  const select = useCallback(
    (data: MessagePages) => {
      const view = pending.reduce((pages, { request, source }) => {
        if (source && isOptimistic(request.change)) {
          return projectMessageChange(pages, folder, { q, recipient, unread }, request, source);
        }
        return pages;
      }, data);
      return { pages: view.pages.map(({ messages }) => messages), pageParams: view.pageParams };
    },
    [pending, folder, q, recipient, unread],
  );

  return useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as number | null,
    queryFn: async ({ queryKey: [, folder, filters], pageParam, signal }): Promise<MessagePage> => {
      const params = new URLSearchParams({ folder });
      if (filters.q) params.set("q", filters.q);
      if (filters.recipient) params.set("recipient", filters.recipient);
      if (filters.unread !== undefined) params.set("unread", String(filters.unread));
      if (pageParam !== null) params.set("before", String(pageParam));
      const messages = await request<MessageSummary[]>(`/api/messages?${params}`, { signal });
      const next = messages.length === PAGE_SIZE ? messages.at(-1)?.id : undefined;
      return { messages, next };
    },
    getNextPageParam: ({ next }) => next,
    select,
  });
}

export function useMessage(id?: number) {
  const pending = usePendingChanges();
  const change = pending.find(
    ({ request, source }) => source && request.id === id && isOptimistic(request.change),
  )?.request.change;
  const select = useCallback(
    (message: MessageDetail) => (change ? applyChange(message, change) : message),
    [change],
  );

  return useQuery({
    queryKey: messageKey(id),
    queryFn:
      id === undefined
        ? skipToken
        : ({ signal }) => request<MessageDetail>(messagePath(id), { signal }),
    select,
  });
}

const affectedQueries = (id: number): QueryFilters[] => [
  { queryKey: listsKey },
  { queryKey: messageKey(id), exact: true },
];

export function useChangeMessage() {
  const client = useQueryClient();
  const cancel = (id: number) =>
    Promise.all(affectedQueries(id).map((query) => client.cancelQueries(query)));
  const refresh = (id: number) =>
    Promise.all(affectedQueries(id).map((query) => client.invalidateQueries(query)));

  return useMutation<void, Error, ChangeRequest, ChangeSource>({
    mutationKey: changeKey,
    networkMode: "always",
    mutationFn: ({ id, change }) => request<void>(messagePath(id), { body: change }),
    onMutate: async ({ id }) => {
      if (
        client.isMutating({
          mutationKey: changeKey,
          predicate: ({ state }) => (state.variables as ChangeRequest).id === id,
        }) > 1
      ) {
        throw new Error("This message is already being updated.");
      }
      await cancel(id);
      return { summary: cachedSummary(client, id) };
    },
    onSuccess: async (_result, change, source) => {
      const { id } = change;
      // Include requests started while the mutation was in progress.
      await cancel(id);
      client.setQueryData<MessageDetail>(
        messageKey(id),
        (detail) => detail && applyChange(detail, change.change),
      );
      for (const [key] of client.getQueriesData<MessagePages>({ queryKey: listsKey })) {
        const [, folder, filters] = key as ReturnType<typeof listKey>;
        client.setQueryData<MessagePages>(
          key,
          (data) => data && projectMessageChange(data, folder, filters, change, source),
        );
      }
      await refresh(id);
    },
    onError: (_error, { id }, source) => {
      if (source) void refresh(id);
    },
  });
}

export function useCreateFolder() {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (name: string) => request<Folder>("/api/folders", { body: { name } }),
    onSuccess: async (folder) => {
      await client.cancelQueries({ queryKey: foldersKey });
      if (!client.getQueryState(foldersKey)) return;
      client.setQueryData<Folder[]>(foldersKey, (folders = []) => {
        if (folders.some(({ id }) => id === folder.id)) return folders;
        return [...folders, folder];
      });
      await client.invalidateQueries({ queryKey: foldersKey });
    },
  });
}
