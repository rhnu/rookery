import { Popover } from "@base-ui/react/popover";
import {
  AtSign,
  CircleAlert,
  LoaderCircle,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import {
  type MouseEvent,
  type RefObject,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { IconButton, MailState, MailTime, splitSender } from "./mail-controls";
import type { MailFilters, MailLocation, MessageSummary } from "./mail-data";
import { mailHref } from "./navigation";

export function activateMailLink(event: MouseEvent<HTMLAnchorElement>, act: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  act();
}

export function hasMailFilters({ q, recipient, unread }: MailFilters) {
  return Boolean(q || recipient || unread !== undefined);
}

export function MailFiltersForm({
  folder,
  filters,
  searchInput,
  onApply,
}: {
  folder: string;
  filters: MailFilters;
  searchInput: RefObject<HTMLInputElement | null>;
  onApply: (filters: MailFilters) => void;
}) {
  const { t } = useTranslation();
  const [searchDraft, setSearchDraft] = useState(filters.q ?? "");
  const [recipientDraft, setRecipientDraft] = useState(filters.recipient ?? "");
  const [unreadDraft, setUnreadDraft] = useState(filters.unread === true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const timer = useRef<number>(undefined);
  const composing = useRef(false);
  const applyRef = useRef(onApply);
  const filtersRef = useRef(filters);

  useLayoutEffect(() => {
    applyRef.current = onApply;
    filtersRef.current = filters;
  });

  useLayoutEffect(() => {
    setSearchDraft(filters.q ?? "");
    return () => window.clearTimeout(timer.current);
  }, [folder, filters.q]);

  function commitSearch(value: string) {
    window.clearTimeout(timer.current);
    const q = value.trim() || undefined;
    if (q !== filtersRef.current.q) applyRef.current({ ...filtersRef.current, q });
  }

  function scheduleSearch(value: string) {
    setSearchDraft(value);
    window.clearTimeout(timer.current);
    if (!composing.current) timer.current = window.setTimeout(() => commitSearch(value), 220);
  }

  function clear(key: keyof MailFilters) {
    window.clearTimeout(timer.current);
    onApply({ ...filters, q: searchDraft.trim() || undefined, [key]: undefined });
    if (key === "q") setSearchDraft("");
    searchInput.current?.focus();
  }

  return (
    <>
      <div className="mail-filter-bar">
        <form
          className="mail-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (!composing.current) commitSearch(searchDraft);
          }}
        >
          <Search aria-hidden="true" size={16} />
          <input
            ref={searchInput}
            aria-label={t("actions.search")}
            aria-keyshortcuts="/"
            value={searchDraft}
            onChange={(event) => scheduleSearch(event.target.value)}
            onCompositionStart={() => {
              composing.current = true;
              window.clearTimeout(timer.current);
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              scheduleSearch(event.currentTarget.value);
            }}
            placeholder={t("actions.search")}
            type="search"
            autoComplete="off"
          />
          <kbd aria-hidden="true">/</kbd>
        </form>
        <Popover.Root
          open={advancedOpen}
          onOpenChange={(open) => {
            if (open) {
              setRecipientDraft(filters.recipient ?? "");
              setUnreadDraft(filters.unread === true);
            }
            setAdvancedOpen(open);
          }}
        >
          <Popover.Trigger
            className="mail-filters-trigger"
            data-mail-icon=""
            aria-label={t("filters.open")}
            title={t("filters.open")}
            data-filtered={Boolean(filters.recipient || filters.unread !== undefined) || undefined}
            render={
              <Button variant="outline" size="icon-sm">
                <SlidersHorizontal />
              </Button>
            }
          />
          <Popover.Portal>
            <Popover.Positioner className="mail-menu-positioner" sideOffset={7} align="end">
              <Popover.Popup className="mail-popover">
                <Popover.Title className="mail-popover-title">{t("filters.title")}</Popover.Title>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    window.clearTimeout(timer.current);
                    onApply({
                      q: searchDraft.trim() || undefined,
                      recipient: recipientDraft.trim() || undefined,
                      unread: unreadDraft || undefined,
                    });
                    setAdvancedOpen(false);
                  }}
                >
                  <label htmlFor="mail-filter-recipient">{t("common.deliveredTo")}</label>
                  <Input
                    id="mail-filter-recipient"
                    placeholder={t("filters.address")}
                    value={recipientDraft}
                    onChange={(event) => setRecipientDraft(event.target.value)}
                    type="search"
                    inputMode="email"
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <label className="mail-checkbox-label">
                    <input
                      type="checkbox"
                      checked={unreadDraft}
                      onChange={(event) => setUnreadDraft(event.target.checked)}
                    />
                    {t("filters.unreadOnly")}
                  </label>
                  <Button size="sm" type="submit">
                    {t("filters.apply")}
                  </Button>
                </form>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {hasMailFilters(filters) && (
        <div className="mail-filter-chips" aria-label={t("filters.applied")}>
          {filters.q && (
            <FilterChip
              label={t("filters.removeSearch")}
              icon={<Search size={13} />}
              onRemove={() => clear("q")}
            >
              {filters.q}
            </FilterChip>
          )}
          {filters.recipient && (
            <FilterChip
              label={t("filters.removeRecipient")}
              icon={<AtSign size={13} />}
              onRemove={() => clear("recipient")}
            >
              {filters.recipient}
            </FilterChip>
          )}
          {filters.unread !== undefined && (
            <FilterChip label={t("filters.removeRead")} onRemove={() => clear("unread")}>
              {filters.unread ? t("filters.unread") : t("filters.read")}
            </FilterChip>
          )}
        </div>
      )}
    </>
  );
}

function FilterChip({
  label,
  icon,
  children,
  onRemove,
}: {
  label: string;
  icon?: ReactNode;
  children: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      className="mail-filter-chip"
      aria-label={label}
      title={`${label} (${children})`}
      onClick={onRemove}
    >
      {icon}
      <span>{children}</span>
      <X aria-hidden="true" size={12} />
    </button>
  );
}

type MessageListProps = {
  location: MailLocation;
  items: MessageSummary[];
  pending: boolean;
  hasData: boolean;
  fetchingNext: boolean;
  nextPage: boolean;
  error: string | null;
  pageError: string | null;
  emptyDescription: string;
  emptyIcon: ReactNode;
  pendingChanges: ReadonlySet<number>;
  list: RefObject<HTMLUListElement | null>;
  listHeading: RefObject<HTMLHeadingElement | null>;
  onOpen: (id: number) => void;
  onRecipientFilter: (recipient: string) => void;
  onStar: (id: number, value: boolean) => void;
  onNextPage: () => void;
  onRetry: () => void;
  onClearFilters: () => void;
};

export function MessageList({
  location,
  items,
  pending,
  hasData,
  fetchingNext,
  nextPage,
  error,
  pageError,
  emptyDescription,
  emptyIcon,
  pendingChanges,
  list,
  listHeading,
  onOpen,
  onRecipientFilter,
  onStar,
  onNextPage,
  onRetry,
  onClearFilters,
}: MessageListProps) {
  const { t } = useTranslation();
  const { folder, messageId, filters } = location;
  const scroll = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const focusedRow = useRef<{ id: number; index: number }>(undefined);
  const scrollKey = mailHref({ folder, filters });
  const filtered = Boolean(filters && hasMailFilters(filters));

  useLayoutEffect(() => {
    if (scroll.current?.getClientRects().length) {
      scroll.current.scrollTop = hasData ? (scrollPositions.current.get(scrollKey) ?? 0) : 0;
    }
  }, [scrollKey, hasData, messageId]);

  useLayoutEffect(() => {
    const focused = focusedRow.current;
    if (!focused || items.some(({ id }) => id === focused.id)) return;
    focusedRow.current = undefined;
    if (document.activeElement !== document.body) return;
    const next = items[Math.min(focused.index, items.length - 1)];
    const link =
      next && list.current?.querySelector<HTMLAnchorElement>(`[data-message-link="${next.id}"]`);
    (link ?? listHeading.current)?.focus({ preventScroll: true });
  }, [items, list, listHeading]);

  return (
    <div
      className="mail-list-scroll"
      ref={scroll}
      onScroll={(event) => {
        if (hasData && event.currentTarget.getClientRects().length) {
          scrollPositions.current.set(scrollKey, event.currentTarget.scrollTop);
        }
      }}
    >
      {error && !hasData ? (
        <MailState
          error
          icon={<CircleAlert />}
          title={t("messages.loadFailed")}
          description={error}
          action={
            <Button size="sm" variant="outline" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : pending ? (
        <MailState icon={<LoaderCircle className="mail-spinner" />} title={t("messages.loading")} />
      ) : items.length === 0 ? (
        <MailState
          icon={filtered ? <Search /> : emptyIcon}
          title={filtered ? t("messages.noMatches") : t("messages.empty")}
          description={filtered ? t("messages.adjust") : emptyDescription}
          action={
            filtered && (
              <Button size="sm" variant="outline" onClick={onClearFilters}>
                {t("filters.clear")}
              </Button>
            )
          }
        />
      ) : null}
      {error && hasData && (
        <div className="mail-list-error" role="alert">
          <p>
            {t("messages.refreshFailed")} {error}
          </p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      )}
      <ul
        className="mail-list-items"
        ref={list}
        aria-label={t("messages.title")}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            focusedRow.current = undefined;
        }}
      >
        {items.map((message, index) => (
          <li
            key={message.id}
            className="mail-row"
            data-unread={!message.read || undefined}
            data-selected={message.id === messageId || undefined}
            onFocus={() => {
              focusedRow.current = { id: message.id, index };
            }}
          >
            <a
              className="mail-row-link"
              href={mailHref({ ...location, messageId: message.id })}
              data-message-link={message.id}
              aria-current={message.id === messageId ? "true" : undefined}
              onClick={(event) => activateMailLink(event, () => onOpen(message.id))}
            >
              {!message.read && <span className="sr-only">{t("messages.unread")}</span>}
              <span className="sr-only">{message.sender || t("common.unknownSender")}</span>
              <span
                className="mail-row-sender"
                dir="auto"
                title={message.sender}
                aria-hidden="true"
              >
                {splitSender(message.sender).name || t("common.unknownSender")}
              </span>
              <MailTime timestamp={message.received_at} abbreviated />
              <span className="mail-row-subject" dir="auto" title={message.subject || undefined}>
                {message.subject || t("common.noSubject")}
              </span>
            </a>
            {message.recipient ? (
              <button
                type="button"
                className="mail-row-recipient"
                aria-label={t("filters.recipient", { address: message.recipient })}
                title={t("filters.recipient", { address: message.recipient })}
                onClick={() => onRecipientFilter(message.recipient)}
              >
                {message.recipient}
              </button>
            ) : (
              <span className="mail-row-recipient">{t("common.unknownRecipient")}</span>
            )}
            <IconButton
              className="mail-row-star"
              data-starred={message.starred || undefined}
              label={message.starred ? t("actions.unstar") : t("actions.star")}
              aria-pressed={message.starred}
              aria-disabled={pendingChanges.has(message.id)}
              onClick={() => onStar(message.id, !message.starred)}
            >
              <Star />
            </IconButton>
          </li>
        ))}
      </ul>
      {(nextPage || pageError) && (
        <div className="mail-list-pagination">
          {pageError && (
            <p role="alert" className="mail-inline-error">
              {t("messages.pageFailed")} {pageError}
            </p>
          )}
          <Button size="sm" variant="outline" disabled={fetchingNext} onClick={onNextPage}>
            {fetchingNext
              ? t("messages.loadingMore")
              : pageError
                ? t("common.retry")
                : t("messages.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}
