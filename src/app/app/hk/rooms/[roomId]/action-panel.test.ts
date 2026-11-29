import { RoomStatus } from "@prisma/client";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./inspection-panel", () => ({ InspectionPanel: () => null }));

import { ActionPanel } from "./action-panel";

type Props = ComponentProps<typeof ActionPanel>;
const activeRoomBlock: NonNullable<Props["activeRoomBlock"]> = {
  reason: "DEEP_CLEANING",
  startDate: "2026-09-15",
  endDate: "2026-09-17",
  note: "Replace <filter> & inspect vents.",
};

function renderPanel(props: Partial<Props> = {}) {
  return renderToStaticMarkup(createElement(ActionPanel, {
    roomId: 108,
    status: RoomStatus.OOO,
    activeCleaningSession: null,
    latestCompletedCleaningSession: null,
    assignedHousekeeperName: null,
    ...props,
  }));
}

const activeBlockSentence = "This room is Out of Order under an active Room Block.";

describe("OOO action panel", () => {
  it("renders the exact active-block copy, English dates, exclusive end, and escaped note", () => {
    const html = renderPanel({ activeRoomBlock });
    expect(html).toContain(activeBlockSentence);
    expect(html).toContain("Deep Cleaning");
    expect(html).toContain("15 Sep 2026 up to but not including 17 Sep 2026");
    expect(html).not.toContain("2026-09-15");
    expect(html).toContain("Replace &lt;filter&gt; &amp; inspect vents.");
    expect(html).not.toContain("No active room block covers today");
  });

  it("defaults omitted block and permission props to no block and no FO link", () => {
    const html = renderPanel();
    expect(html).toContain("No active room block covers today.");
    expect(html).not.toContain(activeBlockSentence);
    expect(html).not.toContain('href="/app/fo/room-blocks"');
    expect(html).toContain("Ask Front Office to review this room in Room Blocks.");
    expect(html).not.toContain("Contact an administrator");
  });

  it("omits notes when the active block has no note", () => {
    const html = renderPanel({ activeRoomBlock: { ...activeRoomBlock, note: null } });
    expect(html).toContain(activeBlockSentence);
    expect(html).not.toContain(">Notes<");
  });

  it.each([true, false])("gates the FO link on the existing permission result (%s)", (canManageRoomBlocks) => {
    const html = renderPanel({ activeRoomBlock, canManageRoomBlocks });
    expect(html.includes('href="/app/fo/room-blocks"')).toBe(canManageRoomBlocks);
    expect(html.includes("Ask Front Office to review this room in Room Blocks.")).toBe(!canManageRoomBlocks);
  });

  it("allows authorized users to review Room Blocks even when no block covers today", () => {
    const html = renderPanel({ activeRoomBlock: null, canManageRoomBlocks: true });
    expect(html).toContain("No active room block covers today.");
    expect(html).toContain('href="/app/fo/room-blocks"');
    expect(html).not.toContain(activeBlockSentence);
  });

  it("keeps OOO details visible even when an old cleaning session remains", () => {
    const html = renderPanel({
      activeRoomBlock,
      activeCleaningSession: { startedAt: new Date("2026-09-15T01:00:00Z"), housekeeperName: "Attendant" },
    });
    expect(html).toContain(activeBlockSentence);
    expect(html).not.toContain("Cleaning in Progress");
  });
});
