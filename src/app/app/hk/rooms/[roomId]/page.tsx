import { ReservationStatus, RoomStatus } from "@prisma/client";
import { differenceInCalendarDays } from "date-fns";
import { notFound } from "next/navigation";

import { auth } from "@/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { todayDateOnly } from "@/lib/date-only";
import { formatCompactDateID } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";

import { ActionPanel } from "./action-panel";
import { HousekeeperWorkPanel } from "./housekeeper-work-panel";
import { RoomHeader } from "./room-header";
import { RoomHistory } from "./room-history";
import { StatusInfo } from "./status-info";

export const dynamic = "force-dynamic";

function nightsLabel(arrivalDate: Date, departureDate: Date) {
  const nights = Math.max(1, differenceInCalendarDays(departureDate, arrivalDate));

  return nights === 1 ? "1 night" : `${nights} nights`;
}

function stayoverNightsLabel(date: Date, arrivalDate: Date, departureDate: Date) {
  const currentNight = Math.max(1, differenceInCalendarDays(date, arrivalDate) + 1);
  const totalNights = Math.max(1, differenceInCalendarDays(departureDate, arrivalDate));

  return `Night ${Math.min(currentNight, totalNights)}/${totalNights}`;
}

function etaFromNotes(notes: string | null) {
  const etaMatch = notes?.match(/\bETA\s*:?\s*([0-2]?\d:[0-5]\d)\b/i);

  return etaMatch?.[1] ?? null;
}

function HousekeeperDeniedPanel() {
  return (
    <Card className="rounded-lg p-0">
      <CardHeader className="border-b border-border px-5 py-4 rounded-t-lg">
        <CardTitle className="text-base font-semibold">Room Attendant Tasks</CardTitle>
      </CardHeader>
      <CardContent className="px-5 py-4 text-sm text-muted-foreground leading-relaxed">
        This room is not assigned to you today. Cleaning actions are available only to the assigned room attendant.
      </CardContent>
    </Card>
  );
}

export default async function HKRoomDetailPage({
  params,
}: {
  params: Promise<{ roomId: string }>;
}) {
  const { roomId } = await params;
  const parsedRoomId = Number(roomId);

  if (!Number.isInteger(parsedRoomId) || parsedRoomId <= 0) {
    notFound();
  }

  const { today } = todayDateOnly();
  const session = await auth();
  const currentUserId = Number(session?.user.id);
  const canInspect =
    session?.user.role === "HK" || session?.user.role === "ADMIN" || session?.user.role === "GM";
  const canManageRoomBlocks = !!session?.user.role && can(session.user.role, "room_blocks:manage");
  const [room, activeCleaningSession, latestCompletedCleaningSession, assignment, latestStatusLog, activeRoomBlock] =
    await Promise.all([
      prisma.room.findUnique({
        where: { id: parsedRoomId },
        include: {
          roomType: true,
          housekeepingLogs: {
            include: { updatedBy: { select: { fullName: true } } },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 20,
          },
          reservations: {
            where: {
              OR: [
                { status: ReservationStatus.CHECKED_IN },
                { status: ReservationStatus.CHECKED_OUT },
                {
                  status: ReservationStatus.CONFIRMED,
                  arrivalDate: { gte: today },
                },
              ],
            },
            include: { guest: { select: { fullName: true } } },
            orderBy: [{ departureDate: "desc" }, { arrivalDate: "asc" }],
          },
        },
      }),
      prisma.cleaningSession.findFirst({
        where: {
          roomId: parsedRoomId,
          startedAt: { not: null },
          finishedAt: null,
        },
        include: { housekeeper: { select: { fullName: true } } },
        orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
      }),
      prisma.cleaningSession.findFirst({
        where: {
          roomId: parsedRoomId,
          startedAt: { not: null },
          finishedAt: { not: null },
        },
        include: { housekeeper: { select: { fullName: true } } },
        orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
      }),
      prisma.housekeepingAssignment.findFirst({
        where: { roomId: parsedRoomId, date: today },
        include: { housekeeper: { select: { id: true, fullName: true } } },
      }),
      // Keep status metadata independent of the capped, note-inclusive history.
      prisma.housekeepingLog.findFirst({
        where: {
          roomId: parsedRoomId,
          NOT: { newStatus: { equals: prisma.housekeepingLog.fields.oldStatus } },
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        select: {
          newStatus: true,
          updatedAt: true,
          note: true,
          linenChanged: true,
          towelChanged: true,
        },
      }),
      prisma.roomBlock.findFirst({
        where: {
          roomId: parsedRoomId,
          status: "ACTIVE",
          startDate: { lte: today },
          endDate: { gt: today },
        },
        orderBy: [{ startDate: "desc" }, { id: "desc" }],
        select: { reason: true, startDate: true, endDate: true, note: true },
      }),
    ]);

  if (!room) {
    notFound();
  }

  const recentGuest =
    room.reservations
      .filter((reservation) => reservation.status === ReservationStatus.CHECKED_OUT)
      .sort((first, second) => second.departureDate.getTime() - first.departureDate.getTime())[0] ??
    null;
  const currentGuest =
    room.reservations
      .filter((reservation) => reservation.status === ReservationStatus.CHECKED_IN)
      .sort((first, second) => first.departureDate.getTime() - second.departureDate.getTime())[0] ??
    null;
  const upcomingReservation =
    room.reservations
      .filter((reservation) => reservation.status === ReservationStatus.CONFIRMED)
      .sort((first, second) => first.arrivalDate.getTime() - second.arrivalDate.getTime())[0] ??
    null;

  const isAssignedToCurrentUser =
    canInspect && assignment?.housekeeperId === currentUserId;
  const activeCleaningSessionForPanel =
    activeCleaningSession?.startedAt
      ? {
          startedAt: activeCleaningSession.startedAt,
          housekeeperName: activeCleaningSession.housekeeper.fullName,
        }
      : null;
  const latestCompletedCleaningSessionForPanel =
    latestCompletedCleaningSession?.startedAt &&
    latestCompletedCleaningSession.finishedAt
      ? {
          startedAt: latestCompletedCleaningSession.startedAt,
          finishedAt: latestCompletedCleaningSession.finishedAt,
          housekeeperName: latestCompletedCleaningSession.housekeeper.fullName,
          note: latestStatusLog?.newStatus === RoomStatus.VCU ? latestStatusLog.note : null,
          linenChanged: latestStatusLog?.newStatus === RoomStatus.VCU ? latestStatusLog.linenChanged : false,
          towelChanged: latestStatusLog?.newStatus === RoomStatus.VCU ? latestStatusLog.towelChanged : false,
        }
      : null;
  const activeSessionBelongsToCurrentUser =
    activeCleaningSession?.housekeeperId === currentUserId;
  const canStartCleaning =
    isAssignedToCurrentUser &&
    !activeCleaningSession &&
    (room.status === RoomStatus.VD || room.status === RoomStatus.OD);
  const canFinishCleaning =
    isAssignedToCurrentUser &&
    activeSessionBelongsToCurrentUser &&
    (room.status === RoomStatus.VD || room.status === RoomStatus.OD);
  const workContext = currentGuest
    ? {
        label: "In-house guest",
        guestName: currentGuest.guest.fullName,
        detail: stayoverNightsLabel(
          today,
          currentGuest.arrivalDate,
          currentGuest.departureDate,
        ),
        notes: currentGuest.notes,
      }
    : upcomingReservation
      ? {
          label: "Next arrival",
          guestName: upcomingReservation.guest.fullName,
          detail: `${formatCompactDateID(upcomingReservation.arrivalDate)} · ${nightsLabel(
            upcomingReservation.arrivalDate,
            upcomingReservation.departureDate,
          )}${
            etaFromNotes(upcomingReservation.notes)
              ? ` · ETA ${etaFromNotes(upcomingReservation.notes)}`
              : ""
          }`,
          notes: upcomingReservation.notes,
        }
      : null;

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-4 md:px-6 md:py-6 text-slate-900">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        <RoomHeader
          roomNumber={room.number}
          roomTypeName={room.roomType.name}
          status={room.status}
        />
        <StatusInfo
          status={room.status}
          statusSince={latestStatusLog?.updatedAt ?? null}
          currentGuest={
            currentGuest
              ? {
                  guestName: currentGuest.guest.fullName,
                  notes: currentGuest.notes,
                }
              : null
          }
          recentGuest={
            recentGuest
              ? {
                  guestName: recentGuest.guest.fullName,
                  departureDate: recentGuest.departureDate,
                }
              : null
          }
          upcomingReservation={
            upcomingReservation
              ? {
                  guestName: upcomingReservation.guest.fullName,
                  arrivalDate: upcomingReservation.arrivalDate,
                  notes: upcomingReservation.notes,
                }
              : null
          }
        />
        {isAssignedToCurrentUser ? (
          <>
            <HousekeeperWorkPanel
              roomId={room.id}
              roomNumber={room.number}
              canStart={canStartCleaning}
              canFinish={canFinishCleaning}
              activeCleaningSession={activeCleaningSessionForPanel}
              latestCompletedCleaningSession={
                latestCompletedCleaningSessionForPanel
                  ? {
                      finishedAt:
                        latestCompletedCleaningSessionForPanel.finishedAt,
                    }
                  : null
              }
              workContext={workContext}
              isTurnover={room.status === RoomStatus.VD}
            />

          </>
        ) : null}
        {canInspect && !isAssignedToCurrentUser ? (
          <HousekeeperDeniedPanel />
        ) : null}
        {canInspect || room.status === RoomStatus.OOO ? (
          <>
            {!isAssignedToCurrentUser || room.status === RoomStatus.VCU || room.status === RoomStatus.OOO ? (
              <ActionPanel
                roomId={room.id}
                status={room.status}
                activeCleaningSession={activeCleaningSessionForPanel}
                latestCompletedCleaningSession={latestCompletedCleaningSessionForPanel}
                assignedHousekeeperName={assignment?.housekeeper.fullName ?? null}
                activeRoomBlock={activeRoomBlock ? {
                  reason: activeRoomBlock.reason,
                  startDate: activeRoomBlock.startDate.toISOString().slice(0, 10),
                  endDate: activeRoomBlock.endDate.toISOString().slice(0, 10),
                  note: activeRoomBlock.note,
                } : null}
                canManageRoomBlocks={canManageRoomBlocks}
              />
            ) : null}
            {canInspect ? <RoomHistory logs={room.housekeepingLogs} /> : null}
          </>
        ) : null}
      </div>
    </main>
  );
}
