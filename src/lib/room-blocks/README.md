# Room blocks

## Consumer contracts

- `actions.ts`: `createRoomBlockAction(input: unknown)` and
  `releaseRoomBlockAction(input: unknown)` return `Promise<RoomBlockActionResult>`.
  Both accept a plain object or `FormData`, authenticate FO/ADMIN, validate transport
  input, and revalidate only after commit. UI must check `result.ok`.
- `schema.ts`: `CreateRoomBlockInput` is `{ roomId: number | string;
  startDate: string; endDate: string; reason?: RoomBlockReason; note?: string }`.
  Reason defaults to `MAINTENANCE`; note is trimmed and limited to 2,000 characters.
  `ReleaseRoomBlockInput` is `{ blockId: number | string }`.
- `errors.ts`: `RoomBlockActionResult` succeeds with `{ ok: true; blockId: number;
  roomId: number; alreadyReleased?: boolean }`, or fails with `{ ok: false;
  code: RoomBlockFailureCode; error: string; field?: string }`.
  `alreadyReleased` is supplied by release, including idempotent retries.
- `queries.ts`: `getActiveRoomBlocks(input?: ActiveRoomBlocksInput, db?)` returns
  `Promise<RoomBlockSummary[]>`. Filters are optional `roomId`, `roomTypeId`, and
  `range: RoomBlockDateRange`. No range means all active blocks, supporting local
  date changes in the reservation form. `db` defaults to Prisma; authoritative
  mutation checks must pass their transaction client.
- `queries.ts`: `detectRoomBlockReservationConflicts({ roomId, range }, db?)`
  returns `Promise<RoomBlockReservationConflict[]>`: ID, reservation number, and
  arrival/departure `Date` values. Only `CONFIRMED` and `CHECKED_IN` count.
- `overlap.ts` is client-safe: `RoomBlockDateRange` contains hotel-calendar ISO
  strings `{ startDate, endDate }`; `RoomBlockSummary` adds `id`, `roomId`,
  `reason`, and `status`. `overlapsDateRange`, `findOverlappingRoomBlock`,
  `ROOM_BLOCK_REASON_LABELS`, and `roomBlockedMessage` share availability/copy.
- `../reservation-capacity-logic.ts`: `computeDailyRoomTypeCapacity` accepts one
  room type's inventory, active reservations, and blocks, and returns
  `DailyRoomTypeCapacity[]` (`date`, `roomCount`, `reservationCount`,
  `blockedCount`, `available`). Each blocked room is counted once per night.

All query ranges must contain valid `YYYY-MM-DD` hotel dates with start < end.
Ranges are half-open: a stay ending when a block starts, or beginning when a block
ends, does not overlap. Released blocks do not affect availability.

## Transaction ownership

`operations.ts` owns complete create/release transitions, including serializable
transactions, bounded retries, room locks, authoritative reads, conditional writes,
and HK logs. These are internal server operations, not client-callable actions.
Never expose their individual writes or invoke them with a pre-read entity.

Lock ordering follows reservation allocation: room first, room-type capacity
second. Multi-room creation locks assigned room IDs in ascending order. A room lock
serializes same-room allocation/block writes; serializable predicate reads and
retries protect cross-room capacity, including unallocated reservations. A failed
capacity check after block insertion throws, rolling back that insertion. Release
re-reads block state after locating/locking the room and compare-and-sets ACTIVE to
RELEASED. Concurrent operations must retry the entire transaction.

Create sets OOO and logs the transition only when the block covers hotel today.
Before setting OOO, the locked transaction rejects any started-but-unfinished
cleaning session (including earlier dates) with the same message as HK's status
override guard. Both physical OOO/VD transitions separately reject any CHECKED_IN
reservation for the room, regardless of arrival/departure dates: inventory overlap
is not proof that a guest has checked out. These failures throw and roll back the
entire block create/release operation (`CLEANING_IN_PROGRESS` / `ROOM_OCCUPIED`).

Release changes OOO to VD and logs it only when the released block has already
started (`startDate <= hotel today`) and no other active block covers today. This
allows explicit release of an expired block, but releasing an unrelated future
block never clears current OOO. No historical OOO ownership or backfill dates are
inferred. An already released block is an idempotent no-op. Future/expired blocks alone do
not mark a room OOO on creation. Dated inventory availability is derived from
blocks; physical OOO separately gates arrivals on or before hotel today. Night
Audit reconciles physical status as described below.

## OOO vs Room Block Operational Contract

- **Physical state:** `Room.status = OOO` describes the room's current operational
  condition. It is not a dated inventory hold and does not by itself establish
  reservation availability.
- **Inventory:** an `ACTIVE` Room Block removes the room from inventory for its
  half-open hotel-date range `[startDate, endDate)`. Future and expired blocks do
  not cover today; `RELEASED` blocks do not reduce availability. Physical room
  readiness and inventory availability are separate checks.
- **Manual Housekeeping OOO:** entering OOO creates a one-day block for hotel
  today with the exact note `Manual OOO block from Housekeeping`. Leaving OOO
  through either the board or override can release covering blocks only when
  every block has that exact note **and** `endDate = startDate + 1 day`. This is
  the compatibility marker, not a creator-role inference. A multi-day block with
  the same note is protected, as is a one-day FO block without that exact note.
- **Protected exit:** any other covering `ACTIVE` block rejects the entire
  transition with `RoomBlockError("ACTIVE_BLOCK_EXISTS", ...)`. The message names
  the room, reason, exclusive end date, and directs staff to **Front Office >
  Room Blocks** (`/app/fo/room-blocks`) for explicit release. Mixed blocks reject
  before any releases, room updates, or logs. Future/expired blocks are untouched;
  an OOO room with no covering block can still leave OOO. Occupancy, unfinished
  cleaning, conditional-write checks, room locks, serializable transactions, and
  bounded whole-transaction retries remain in force.
- **Existing Night Audit behavior (unchanged by #317):** `executeNightAudit` in
  `src/lib/night-audit.ts` reconciles rooms against the **next business date**,
  not wall-clock today. It locks candidate rooms in ascending ID order and
  re-reads room/block state. A covering active block sets physical status to OOO;
  OOO without a covering block becomes VD for cleaning (including orphan OOO).
  A checked-in guest or started-but-unfinished cleaning session prevents the
  physical transition and produces a warning. Successful transitions have an HK
  log; unchanged status is a no-op. This reconciliation does **not** release or
  rewrite block records. Closing-day metrics are calculated before reconciliation.

HK and FO owners should review this boundary together: a physical status override
must not silently cancel a scheduled inventory hold. Transaction-double unit
coverage is not proof of PostgreSQL concurrency behavior.

## Integration and migration caveat

The #317 backend contract separates dated inventory from physical readiness:
reservation create/edit rejects a physically OOO room when `arrivalDate <= hotel
today`, even without an overlapping active block. For a future arrival, current
OOO status alone does not prevent allocation if no active block overlaps the stay;
all other reservation guards still apply. Dated-block conflicts return
`ROOM_BLOCKED` with English reason/date guidance. Physical OOO remains a separate
guard, not merely a compatibility error constant. Check-in readiness and
transaction checks must still enforce physical readiness and dated blocks.
Money/deposit/signature operations remain canonical.

**Current UI limitation:** the reservation room dropdown excludes OOO rooms
regardless of the selected dates. It is therefore more restrictive than the
backend for future arrivals: a future allocation allowed by the backend may not
be selectable in the dropdown. Do not describe the dropdown as date-aware for
physical OOO filtering.

Legacy OOO statuses are not automatically converted into dated blocks. A legacy
OOO room without an overlapping active block remains blocked for arrivals on or
before hotel today, but current OOO alone does not block future arrivals at the
backend. Record real scheduled outages as dated blocks to protect future inventory.

Overall #317 includes UI and reservation-action changes as well as the shared
OOO-exit protection. HK and FO owners should review the status protection,
operator guidance, and allocation behavior together. Unit tests cover
operation/error paths using transaction doubles; they are not evidence of
PostgreSQL race behavior. Review serializable/lock reasoning and use a dedicated
safe TEST_DATABASE_URL for DB-backed concurrency validation.
