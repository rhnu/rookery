import type { MailFilters, MailLocation } from "./mail-data";

const folderPattern = /^(inbox|starred|trash|[1-9]\d*)$/;

export function isFolder(value: string) {
  return folderPattern.test(value);
}

export function messageNumber(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function mailFilters(raw: Record<string, unknown>): MailFilters {
  const filters: MailFilters = {};
  if (typeof raw.q === "string" && raw.q.trim()) filters.q = raw.q;
  if (typeof raw.recipient === "string" && raw.recipient.trim())
    filters.recipient = raw.recipient.trim();
  if (raw.unread === true || raw.unread === "true") filters.unread = true;
  return filters;
}

// Treat mailbox searches as literal text, including strings like "123" and "false".
export function parseSearch(search: string) {
  return Object.fromEntries(new URLSearchParams(search));
}

export function stringifySearch(search: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(mailFilters(search))) params.set(key, String(value));
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export function mailHref({ folder, messageId, filters = {} }: MailLocation) {
  return `#/${folder}${messageId ? `/${messageId}` : ""}${stringifySearch(filters)}`;
}

/** Keep bookmarks made by the original hash navigator working on first load. */
export function initialHash(hash: string): string {
  if (!hash || hash === "#" || hash === "#/") return "#/inbox";
  return /^#(inbox|starred|trash|[1-9]\d*)(?:\/[1-9]\d*)?$/.test(hash)
    ? `#/${hash.slice(1)}`
    : hash;
}
