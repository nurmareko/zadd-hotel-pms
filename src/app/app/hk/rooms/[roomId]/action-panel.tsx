import { RoomStatus, type RoomBlockReason } from "@prisma/client";
import { parseISO } from "date-fns";
import Link from "next/link";
import type { ReactNode } from "react";

import { formatCompactDateID } from "@/lib/format";
import { ROOM_BLOCK_REASON_LABELS } from "@/lib/room-blocks/overlap";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ActiveCleaningPanel } from "./active-cleaning-panel";
import { InspectionPanel } from "./inspection-panel";

type ActionPanelProps = {
  roomId: number;
  status: RoomStatus;
  activeCleaningSession: {
    startedAt: Date;
    housekeeperName: string;
  } | null;
  latestCompletedCleaningSession: {
    startedAt: Date;
    finishedAt: Date;
    housekeeperName: string;
    note?: string | null;
    linenChanged?: boolean;
    towelChanged?: boolean;
  } | null;
  assignedHousekeeperName: string | null;
  activeRoomBlock?: {
    reason: RoomBlockReason;
    startDate: string;
    endDate: string;
    note: string | null;
  } | null;
  canManageRoomBlocks?: boolean;
};

function InfoCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="rounded-lg p-0">
      <CardHeader className="border-b border-border px-5 py-4 rounded-t-lg">
        <CardTitle className="text-base font-semibold">{title}</CardTitle>
      </CardHeader>
      <CardContent className="px-5 py-4 text-sm text-muted-foreground leading-relaxed">
        {children}
      </CardContent>
    </Card>
  );
}

export function ActionPanel({
  roomId,
  status,
  activeCleaningSession,
  latestCompletedCleaningSession,
  assignedHousekeeperName,
  activeRoomBlock = null,
  canManageRoomBlocks = false,
}: ActionPanelProps) {
  if (status === RoomStatus.OOO) {
    return (
      <InfoCard title="Out of Order (OOO)">
        <div className="space-y-3">
          {activeRoomBlock ? (
            <>
              <p>This room is Out of Order under an active Room Block.</p>
              <dl className="space-y-2">
                <div><dt className="font-medium text-foreground">Reason</dt><dd>{ROOM_BLOCK_REASON_LABELS[activeRoomBlock.reason]}</dd></div>
                <div><dt className="font-medium text-foreground">Blocked period</dt><dd>{formatCompactDateID(parseISO(activeRoomBlock.startDate))} up to but not including {formatCompactDateID(parseISO(activeRoomBlock.endDate))}</dd></div>
                {activeRoomBlock.note ? (
                  <div><dt className="font-medium text-foreground">Notes</dt><dd className="whitespace-pre-wrap break-words">{activeRoomBlock.note}</dd></div>
                ) : null}
              </dl>
            </>
          ) : (
            <p>No active room block covers today. The room’s operational status is still Out of Order.</p>
          )}
          <p>Coordinate with Front Office to review room blocks and return the room to service.</p>
          {canManageRoomBlocks ? (
            <Link href="/app/fo/room-blocks" className="inline-flex min-h-11 items-center rounded-md font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Open Front Office Room Blocks
            </Link>
          ) : (
            <p>Ask Front Office to review this room in Room Blocks.</p>
          )}
        </div>
      </InfoCard>
    );
  }

  if (activeCleaningSession) {
    return (
      <ActiveCleaningPanel
        startedAt={activeCleaningSession.startedAt}
        housekeeperName={activeCleaningSession.housekeeperName}
      />
    );
  }

  if (status === RoomStatus.VD || status === RoomStatus.OD) {
    return (
      <InfoCard title="Awaiting Cleaning">
        {assignedHousekeeperName
          ? `This room is awaiting cleaning and is assigned to ${assignedHousekeeperName}.`
          : "This room is awaiting cleaning and has no attendant assigned today."}
      </InfoCard>
    );
  }

  if (status === RoomStatus.VCU) {
    return (
      <InspectionPanel
        roomId={roomId}
        latestCompletedCleaningSession={latestCompletedCleaningSession}
      />
    );
  }

  return (
    <InfoCard title="Actions">
      This room is in good condition. No action is required.
    </InfoCard>
  );
}
