import { Prisma, type RoomBlock } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction }, TRANSACTION_OPTIONS: {} }));
import { RoomBlockError } from "./errors";
import { setHousekeepingRoomStatus } from "./operations";

const today = new Date("2026-09-14");
const tomorrow = new Date("2026-09-15");
const manualNote = "Manual OOO block from Housekeeping";
type Block = Pick<RoomBlock, "id" | "startDate" | "endDate" | "reason" | "note">;
const generatedBlock: Block = { id: 1, startDate: today, endDate: tomorrow, reason: "MAINTENANCE", note: manualNote };
const protectedBlock: Block = { ...generatedBlock, id: 2, endDate: new Date("2026-09-17"), reason: "RENOVATION", note: "Front Office outage" };

function transactionClient() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 10 }]),
    room: {
      findUnique: vi.fn().mockResolvedValue({ id: 10, number: "101", roomTypeId: 2, status: "OOO" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    reservation: { findFirst: vi.fn().mockResolvedValue(null) },
    cleaningSession: { findFirst: vi.fn().mockResolvedValue(null) },
    roomBlock: {
      findMany: vi.fn().mockResolvedValue([generatedBlock]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    housekeepingLog: { create: vi.fn().mockResolvedValue({ id: 1 }) },
  };
}
let tx: ReturnType<typeof transactionClient>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-14T05:00:00Z"));
  tx = transactionClient();
  mocks.transaction.mockImplementation(async (callback) => callback(tx));
});
afterEach(() => vi.useRealTimers());

describe.each(["board", "override"] as const)("OOO exit protection via %s", (source) => {
  const change = () => setHousekeepingRoomStatus({ roomId: 10, status: "VC", source }, 7);

  it.each([
    ["FO multi-day", protectedBlock],
    ["multi-day with exact HK note", { ...protectedBlock, note: manualNote }],
    ["FO one-day", { ...protectedBlock, endDate: tomorrow }],
    ["one-day without a note", { ...generatedBlock, note: null }],
    ["one-day with a near-match note", { ...generatedBlock, note: `${manualNote} ` }],
  ] satisfies [string, Block][])("rejects %s before any writes", async (_, block) => {
    tx.roomBlock.findMany.mockResolvedValue([block]);
    const error = await change().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(RoomBlockError);
    expect(error).toMatchObject({ code: "ACTIVE_BLOCK_EXISTS" });
    expect((error as Error).message).toContain("Room 101");
    expect((error as Error).message).toContain(block.endDate.toISOString().slice(0, 10));
    expect((error as Error).message).toContain(block.reason === "RENOVATION" ? "Renovation" : "Maintenance");
    expect((error as Error).message).toContain("Front Office > Room Blocks");
    expect(tx.roomBlock.updateMany).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.housekeepingLog.create).not.toHaveBeenCalled();
  });

  it.each([false, true])("rejects mixed blocks before releasing even an eligible block (protected first: %s)", async (protectedFirst) => {
    tx.roomBlock.findMany.mockResolvedValue(protectedFirst ? [protectedBlock, generatedBlock] : [generatedBlock, protectedBlock]);
    await expect(change()).rejects.toMatchObject({ code: "ACTIVE_BLOCK_EXISTS" });
    expect(tx.roomBlock.updateMany).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.housekeepingLog.create).not.toHaveBeenCalled();
  });

  it("releases a generated one-day block and updates physical status atomically", async () => {
    await expect(change()).resolves.toEqual({ ok: true });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
    expect(tx.roomBlock.findMany).toHaveBeenCalledWith({
      where: { roomId: 10, status: "ACTIVE", startDate: { lte: today }, endDate: { gt: today } },
      select: { id: true, startDate: true, endDate: true, reason: true, note: true },
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.roomBlock.findMany.mock.invocationCallOrder[0]);
    expect(tx.roomBlock.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] }, roomId: 10, status: "ACTIVE" }, data: { status: "RELEASED" },
    });
    expect(tx.room.updateMany).toHaveBeenCalledWith({ where: { id: 10, status: "OOO" }, data: { status: "VC" } });
    expect(tx.housekeepingLog.create).toHaveBeenCalledOnce();
  });

  it("can clear physical OOO when no active block covers today", async () => {
    tx.roomBlock.findMany.mockResolvedValue([]);
    await expect(change()).resolves.toEqual({ ok: true });
    expect(tx.roomBlock.updateMany).not.toHaveBeenCalled();
    expect(tx.room.updateMany).toHaveBeenCalledOnce();
  });

  it("retains the conditional release count check", async () => {
    tx.roomBlock.updateMany.mockResolvedValue({ count: 0 });
    await expect(change()).rejects.toMatchObject({ code: "CONCURRENT_CHANGE" });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    expect(tx.housekeepingLog.create).not.toHaveBeenCalled();
  });

  it("retains the conditional room status count check", async () => {
    tx.room.updateMany.mockResolvedValue({ count: 0 });
    await expect(change()).rejects.toMatchObject({ code: "CONCURRENT_CHANGE" });
    expect(tx.housekeepingLog.create).not.toHaveBeenCalled();
  });

  it.each(["P2034", "P2028"])("rechecks covering blocks after a %s retry", async (code) => {
    tx.roomBlock.updateMany.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("retry", { code, clientVersion: "6" }));
    tx.roomBlock.findMany.mockResolvedValueOnce([generatedBlock]).mockResolvedValueOnce([protectedBlock]);
    await expect(change()).rejects.toMatchObject({ code: "ACTIVE_BLOCK_EXISTS" });
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.roomBlock.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it.each(["occupant", "cleaning"])("retains the %s guard before releases", async (guard) => {
    if (guard === "occupant") tx.reservation.findFirst.mockResolvedValue({ id: 99 });
    else tx.cleaningSession.findFirst.mockResolvedValue({ id: 99 });
    await expect(setHousekeepingRoomStatus({ roomId: 10, status: guard === "occupant" ? "OC" : "VC", source }, 7))
          .rejects.toMatchObject({ code: guard === "occupant" ? "ROOM_OCCUPIED" : "CLEANING_IN_PROGRESS" });
    expect(tx.roomBlock.updateMany).not.toHaveBeenCalled();
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });
});
