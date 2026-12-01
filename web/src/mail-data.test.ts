import { describe, expect, it } from "vitest";
import { projectMessageChange, type MessageSummary } from "./mail-data";

function message(id: number, fields: Partial<MessageSummary> = {}): MessageSummary {
  return {
    id,
    sender: "sender@example.org",
    recipient: "inbox@example.org",
    subject: "A message",
    received_at: 1,
    read: false,
    starred: false,
    folder: "inbox",
    status: "ready",
    ...fields,
  };
}

function page(messages: MessageSummary[], next?: number) {
  return { pages: [{ messages, next }], pageParams: [null] };
}

describe("mailbox list changes", () => {
  it("lets one optimistic change roll back while another remains applied", () => {
    const first = message(4);
    const second = message(3);
    const original = page([first, second], 3);
    const star = { id: first.id, change: { action: "star", value: true } } as const;
    const read = { id: second.id, change: { action: "read", value: true } } as const;
    const filtered = { unread: true };

    const afterStar = projectMessageChange(original, "inbox", filtered, star, {});
    const afterBoth = projectMessageChange(afterStar, "inbox", filtered, read, {});
    expect(afterBoth.pages[0].messages.map(({ id }) => id)).toEqual([first.id]);
    expect(afterBoth.pages[0].next).toBe(second.id);

    const afterStarFails = projectMessageChange(original, "inbox", filtered, read, {});
    expect(afterStarFails.pages[0].messages).toEqual([first]);
    expect(original.pages[0].messages).toEqual([first, second]);
    expect(afterStar.pages[0].messages[0].starred).toBe(true);
  });

  it("admits newly starred messages into the loaded range of the Starred view", () => {
    const item = message(5);
    const original = page([message(9, { starred: true }), message(3, { starred: true })], 3);
    const star = { id: item.id, change: { action: "star", value: true } } as const;

    const updated = projectMessageChange(original, "starred", {}, star, { summary: item });
    expect(updated.pages[0].messages.map(({ id }) => id)).toEqual([9, 5, 3]);
    expect(updated.pages[0].next).toBe(3);
    expect(projectMessageChange(original, "starred", { q: "a" }, star, { summary: item })).toBe(
      original,
    );
    expect(
      projectMessageChange(original, "starred", {}, star, {
        summary: { ...item, folder: "trash" },
      }),
    ).toBe(original);
    expect(
      projectMessageChange(
        original,
        "starred",
        {},
        { ...star, id: 2 },
        { summary: { ...item, id: 2 } },
      ),
    ).toBe(original);
  });

  it("moves a message between folder views and removes it from Trash on restore", () => {
    const item = message(3, { folder: "7", starred: true });
    const original = page([item]);
    const trash = { id: item.id, change: { action: "trash" } } as const;

    expect(projectMessageChange(original, "7", {}, trash, {}).pages[0].messages).toEqual([]);
    expect(projectMessageChange(original, "starred", {}, trash, {}).pages[0].messages).toEqual([]);
    const trashed = projectMessageChange(page([]), "trash", {}, trash, { summary: item });
    expect(trashed.pages[0].messages).toMatchObject([{ id: item.id, folder: "trash" }]);
    expect(
      projectMessageChange(trashed, "trash", {}, { id: item.id, change: { action: "restore" } }, {})
        .pages[0].messages,
    ).toEqual([]);
  });
});
