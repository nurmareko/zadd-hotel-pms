"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { ArrangementType, BedType } from "@prisma/client";
import { addDays, formatISO, parseISO } from "date-fns";
import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  useFieldArray,
  useForm,
  useWatch,
  type FieldErrors,
  type FieldPath,
  type Resolver,
} from "react-hook-form";
import { toast } from "sonner";

import { CountryCombobox } from "@/components/country-combobox";
import { PinnedActionFooter } from "@/components/pinned-action-footer";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { countries, findCountryByName } from "@/lib/countries";
import { formatDateID, formatIDR } from "@/lib/format";
import { findOverlappingRoomBlock, roomBlockedMessage, type RoomBlockSummary } from "@/lib/room-blocks/overlap";
import {
  guestIdTypeLabel,
  guestIdTypeOptions,
} from "@/lib/guest-id-type";
import {
  FO_RESERVASI_VIEW_PATHS,
  type FoReservasiView,
} from "@/lib/nav-preferences";
import {
  createReservation,
  getReservationQuote,
  updateReservation,
} from "./actions";
import { GuestLookupDialog } from "./guest-lookup-dialog";
import { safelyRunReservationAction } from "./reservation-errors";
import {
  firstReservationErrorField,
  normalizeReservationFieldPath,
} from "./reservation-form-fields";
import {
  createUnifiedEditReservationSchema,
  createUnifiedReservationSchema,
  type CreateReservationInput,
  type UnifiedReservationInput,
} from "./schema";

type RoomTypeOption = {
  id: number;
  code: string;
  name: string;
  capacity: number;
  baseRate: string;
};

type RoomOption = {
  id: number;
  number: string;
  floor: number;
  status: string;
  roomTypeId: number;
  bedType: BedType;
};

type ActiveReservation = {
  id: number;
  roomId: number;
  arrivalDate: string;
  departureDate: string;
};

type ReservationFormProps = {
  defaultValues: CreateReservationInput;
  mealPlanPrices: Record<ArrangementType, number>;
  roomTypes: RoomTypeOption[];
  rooms: RoomOption[];
  activeReservations: ActiveReservation[];
  activeRoomBlocks: RoomBlockSummary[];
  mode?: "create" | "edit" | "view";
  reservationId?: number;
  createOrigin?: FoReservasiView;
  returnHref?: string;
  submitLabel?: string;
  viewFooterActions?: ReactNode;
  readOnlyStayTotal?: string;
  readOnlyInclusionTotal?: string;
  readOnlyDeposit?: string;
  readOnlyNightlySchedule?: Array<{ date: string; rateAmount: string }>;
};

const fieldScrollMarginClassName = "scroll-mt-24 scroll-mb-40";
const fieldClassName = `h-11 rounded-md border-slate-300 bg-white text-sm focus:border-emerald-500 focus:ring-emerald-500 ${fieldScrollMarginClassName}`;
const textareaClassName = `min-h-20 rounded-md border-slate-300 bg-white text-sm focus:border-emerald-500 focus:ring-emerald-500 ${fieldScrollMarginClassName}`;
const selectClassName = `h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm outline-none transition-colors focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 ${fieldScrollMarginClassName}`;
const sectionTitleClassName = "text-base font-semibold text-slate-900";
const cardClassName =
  "overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm";
const cardHeaderClassName =
  "flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5";
const cardContentClassName = "p-4 sm:p-5";
const iconButtonClassName =
  "inline-flex size-11 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 shadow-sm transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50";

const reservationTypeOptions = [
  { value: "INDIVIDUAL", label: "Individual" },
  { value: "COMPANY", label: "Corporate" },
  { value: "GOVERNMENT", label: "Government" },
  { value: "OTA", label: "Online Travel Agency (OTA)" },
  { value: "WALK_IN", label: "Walk-in" },
] as const;

const arrangementTypeLabels = {
  RO: "RO — Room Only",
  BB: "BB — Bed & Breakfast",
  HB: "HB — Breakfast + One Main Meal",
  FB: "FB — Breakfast, Lunch & Dinner",
} as const;

const bedTypeLabels: Record<BedType, string> = {
  KING: "King Bed",
  QUEEN: "Queen Bed",
  TWIN: "Twin Beds",
  SINGLE: "Single Bed",
};

const roomOperationalStatusLabels: Record<string, string> = {
  VC: "VC - Vacant Clean",
  VD: "VD - Vacant Dirty",
  OC: "OC - Occupied Clean",
  OD: "OD - Occupied Dirty",
  VCU: "VCU - Awaiting Inspection",
  OOO: "OOO - Out of Order",
};
function dayAfter(dateValue: string) {
  const parsed = parseISO(dateValue);

  if (Number.isNaN(parsed.getTime())) {
    return "";
  }

  return formatISO(addDays(parsed, 1), { representation: "date" });
}

function pricingKey(
  arrivalDate: string,
  departureDate: string,
  arrangementType: string,
  rooms: Array<{ roomTypeId: string; adults: string; children: string; customRate?: string }>,
  customMealUnitPrice?: number,
) {
  const roomKey = rooms
    .map((room) => `${room.roomTypeId}:${room.adults}:${room.children}:${room.customRate ?? ""}`)
    .join(",");

  return `${arrivalDate}|${departureDate}|${arrangementType}|${roomKey}|${customMealUnitPrice ?? ""}`;
}

function nightsBetween(arrivalDate: string, departureDate: string) {
  const arrival = new Date(`${arrivalDate}T00:00:00Z`);
  const departure = new Date(`${departureDate}T00:00:00Z`);

  if (Number.isNaN(arrival.getTime()) || Number.isNaN(departure.getTime())) {
    return 0;
  }

  return Math.max(
    0,
    Math.round((departure.getTime() - arrival.getTime()) / 86_400_000),
  );
}

function RequiredMark() {
  return (
    <>
      <span className="text-red-500" aria-hidden="true">
        *
      </span>
      <span className="sr-only"> (required)</span>
    </>
  );
}

function ReadOnlyField({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-1 wrap-break-word whitespace-pre-wrap text-sm font-medium text-slate-900">
        {value || "—"}
      </dd>
    </div>
  );
}

function ReadOnlySection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <h2 className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-sm font-semibold text-slate-700">
        {title}
      </h2>
      <dl className="grid gap-x-6 gap-y-4 p-5 sm:grid-cols-2">{children}</dl>
    </section>
  );
}

function overlapsStay(
  reservation: ActiveReservation,
  arrivalDate: string,
  departureDate: string,
) {
  return (
    reservation.arrivalDate < departureDate &&
    reservation.departureDate > arrivalDate
  );
}

function unifiedDefaultValues(
  defaultValues: CreateReservationInput,
): UnifiedReservationInput {
  return {
    guestId: defaultValues.guestId ?? null,
    fullName: defaultValues.fullName,
    idType: defaultValues.idType,
    idNumber: defaultValues.idNumber,
    phone: defaultValues.phone,
    email: defaultValues.email,
    address: defaultValues.address,
    nationality: defaultValues.nationality,
    arrivalDate: defaultValues.arrivalDate,
    departureDate: defaultValues.departureDate,
    reservationType: defaultValues.reservationType,
    arrangementType: defaultValues.arrangementType,
    notes: defaultValues.notes,
    collectDepositNow: false,
    depositReference: "",
    rooms: [
      {
        roomTypeId: defaultValues.roomTypeId,
        roomId: defaultValues.roomId,
        adults: defaultValues.adults,
        children: defaultValues.children,
      },
    ],
  };
}

function firstRoomReservationValues(
  values: UnifiedReservationInput,
): CreateReservationInput {
  const firstRoom = values.rooms[0] ?? {
    roomTypeId: "",
    roomId: "",
    adults: "1",
    children: "0",
  };

  return {
    guestId: values.guestId ?? null,
    fullName: values.fullName,
    idType: values.idType,
    idNumber: values.idNumber,
    phone: values.phone,
    email: values.email,
    address: values.address,
    nationality: values.nationality,
    roomTypeId: firstRoom.roomTypeId,
    roomId: firstRoom.roomId,
    arrivalDate: values.arrivalDate,
    departureDate: values.departureDate,
    adults: firstRoom.adults,
    children: firstRoom.children,
    reservationType: values.reservationType,
    arrangementType: values.arrangementType,
    notes: values.notes,
  };
}

export function ReservationForm({
  defaultValues,
  mealPlanPrices,
  roomTypes,
  rooms,
  activeReservations,
  activeRoomBlocks,
  mode = "create",
  reservationId,
  createOrigin = "list",
  returnHref = FO_RESERVASI_VIEW_PATHS.list,
  submitLabel = "Save Reservation",
  viewFooterActions,
  readOnlyStayTotal,
  readOnlyInclusionTotal,
  readOnlyDeposit,
  readOnlyNightlySchedule = [],
}: ReservationFormProps) {
  const router = useRouter();
  const arrangementTypeOptions = (["RO", "BB", "HB", "FB"] as const).map((value) => ({
    value, label: arrangementTypeLabels[value], price: mealPlanPrices[value],
  }));
  const hasMountedRoomValidation = useRef(false);

  const [isCreated, setIsCreated] = useState(false);
  const [batchRoomTypeId, setBatchRoomTypeId] = useState("");
  const [batchQuantity, setBatchQuantity] = useState("2");
  const [availabilityRefresh, setAvailabilityRefresh] = useState(0);

  const isViewMode = mode === "view";
  const isCreateMode = mode === "create";

  const formSectionClassName = isCreateMode ? "min-w-0" : cardClassName;
  const compactCardHeader = isCreateMode ? "flex flex-wrap items-center justify-between gap-1 px-2 pt-2 pb-1" : cardHeaderClassName;
  const compactCardContent = isCreateMode ? "px-2 pb-2" : cardContentClassName;

  const reservationAsideStyle = {
    "--reservation-aside-top-offset": "1.25rem",
    "--reservation-aside-bottom-clearance": "1.25rem",
    "--reservation-aside-max-height":
      "calc(100dvh - var(--reservation-aside-top-offset) - var(--reservation-aside-bottom-clearance))",
  } as CSSProperties;
  const reservationSchema = useMemo(
    () =>
      isCreateMode
        ? createUnifiedReservationSchema(roomTypes)
        : createUnifiedEditReservationSchema(roomTypes),
    [isCreateMode, roomTypes],
  );
  const form = useForm<UnifiedReservationInput>({
    resolver: zodResolver(reservationSchema) as unknown as Resolver<
      UnifiedReservationInput
    >,
    mode: "onChange",
    shouldFocusError: false,
    defaultValues: unifiedDefaultValues(defaultValues),
  });

  const collectDepositNow = useWatch({ control: form.control, name: "collectDepositNow" });
  const advanceDepositAmount = useWatch({ control: form.control, name: "advanceDepositAmount" });
  const depositMethod = useWatch({ control: form.control, name: "depositMethod" });
  const guestId = useWatch({ control: form.control, name: "guestId" });
  const roomsFieldArray = useFieldArray({
    control: form.control,
    name: "rooms",
  });
  const [
    arrivalDate,
    departureDate,
    arrangementType,
    roomRows,
  ] = useWatch({
    control: form.control,
    name: [
      "arrivalDate",
      "departureDate",
      "arrangementType",
      "rooms",
    ],
  });
  const customMealUnitPrice = useWatch({ control: form.control, name: "customMealUnitPrice" });
  const watchedRoomRows = useMemo(() => roomRows ?? [], [roomRows]);
  const selectedRoomIds = useMemo(
    () =>
      watchedRoomRows
        .map((room) => Number(room.roomId || 0))
        .filter((roomId) => roomId > 0),
    [watchedRoomRows],
  );
  const nights = nightsBetween(arrivalDate, departureDate);
  const minDeparture = arrivalDate ? dayAfter(arrivalDate) : undefined;
  const roomTypeIds = useMemo(
    () => watchedRoomRows.map((room) => room.roomTypeId),
    [watchedRoomRows],
  );
  const currentPricingKey = pricingKey(
    arrivalDate,
    departureDate,
    arrangementType,
    watchedRoomRows,
    arrangementType === "RO" ? undefined : customMealUnitPrice,
  );
  const initialPricingKey = pricingKey(
    defaultValues.arrivalDate,
    defaultValues.departureDate,
    defaultValues.arrangementType,
    [
      {
        roomTypeId: defaultValues.roomTypeId,
        adults: defaultValues.adults,
        children: defaultValues.children,
      },
    ],
  );
  const pricingChanged = mode === "edit" && currentPricingKey !== initialPricingKey;
  // Guest-count changes update inclusions, not the saved room-rate snapshot.
  const roomPricingChanged = mode === "edit" && (
    arrivalDate !== defaultValues.arrivalDate ||
    departureDate !== defaultValues.departureDate ||
    watchedRoomRows[0]?.roomTypeId !== defaultValues.roomTypeId
  );
  const [resolvedQuote, setResolvedQuote] = useState<{
    key: string;
    roomTotal: number | null;
    inclusionTotal: number;
    reservationTotal: number | null;
    deposits: number[];
    standardFirstNightRates: number[];
    availableRoomsByRoomTypeId: Record<number, number> | null;
    inclusionRooms: Array<{
      pax: number;
      nights: number;
      unitPrice: number;
      total: number;
    }>;
    error: string | null;
  } | null>(null);
  const canResolveQuote =
    !isViewMode &&
    nights > 0 &&
    roomTypeIds.length > 0 &&
    roomTypeIds.every((roomTypeId) => Number(roomTypeId) > 0);

  useEffect(() => {
    if (!canResolveQuote || (mode === "edit" && !pricingChanged)) {
      return;
    }

    let ignore = false;
    const quoteKey = currentPricingKey;

    void safelyRunReservationAction(
      () =>
        getReservationQuote({
          rooms: watchedRoomRows,
          customMealUnitPrice: arrangementType === "RO" ? undefined : customMealUnitPrice,
          arrangementType,
          arrivalDate,
          departureDate,
        }),
      "quote",
    ).then((result) => {
      if (ignore) {
        return;
      }

      setResolvedQuote(
        result.ok
          ? {
              key: quoteKey,
              roomTotal: Number(result.roomTotal),
              inclusionTotal: Number(result.inclusionTotal),
              reservationTotal: Number(result.reservationTotal),
              deposits: result.deposits.map(Number),
              standardFirstNightRates: result.standardFirstNightRates,
              availableRoomsByRoomTypeId: result.availableRoomsByRoomTypeId,
              inclusionRooms: result.inclusionRooms.map((room) => ({
                ...room,
                unitPrice: Number(room.unitPrice),
                total: Number(room.total),
              })),
              error: null,
            }
          : {
              key: quoteKey,
              roomTotal: null,
              inclusionTotal: 0,
              reservationTotal: null,
              deposits: [],
              standardFirstNightRates: [],
              availableRoomsByRoomTypeId: null,
              inclusionRooms: [],
              error: result.error,
            },
      );
    });

    return () => {
      ignore = true;
    };
  }, [
    arrangementType,
    arrivalDate,
    canResolveQuote,
    currentPricingKey,
    customMealUnitPrice,
    departureDate,
    mode,
    pricingChanged,
    watchedRoomRows,
  ]);

  const activeQuote =
    resolvedQuote?.key === currentPricingKey ? resolvedQuote : null;
  const quotedDeposits = activeQuote?.deposits;
  const defaultDeposit = quotedDeposits?.every((amount) => amount === quotedDeposits[0])
    ? quotedDeposits[0] : undefined;
  useEffect(() => {
    if (isCreateMode && quotedDeposits?.length &&
        !form.getFieldState("advanceDepositAmount").isDirty) {
      form.setValue("advanceDepositAmount", defaultDeposit, { shouldValidate: true });
    }
  }, [defaultDeposit, quotedDeposits, form, isCreateMode]);
  const quoteRequested =
    canResolveQuote && !(mode === "edit" && !pricingChanged);
  const isQuotePending = quoteRequested && activeQuote === null;
  const quoteError = activeQuote?.error ?? null;
  // Fetch counts even while a new room row has no type selected. Counts are
  // before this form's selection; never derive inventory from assigned rooms.
  const [availabilityQuote, setAvailabilityQuote] = useState<{
    key: string;
    counts: Record<number, number> | null;
    error: string | null;
  } | null>(null);
  const availabilityKey = `${arrivalDate}|${departureDate}|${availabilityRefresh}`;
  const availabilityProbeTypeId = roomTypes[0]?.id;
  useEffect(() => {
    if (!isCreateMode || nights <= 0 || !availabilityProbeTypeId) return;
    let ignore = false;
    void safelyRunReservationAction(() => getReservationQuote({
      arrivalDate,
      departureDate,
      arrangementType: "RO",
      rooms: [{ roomTypeId: String(availabilityProbeTypeId), roomId: "", adults: "1", children: "0" }],
    }), "quote").then((result) => {
      if (ignore) return;
      setAvailabilityQuote({
        key: availabilityKey,
        counts: result.ok ? result.availableRoomsByRoomTypeId : null,
        error: result.ok ? null : result.error,
      });
    });
    return () => { ignore = true; };
  }, [arrivalDate, departureDate, nights, isCreateMode, availabilityKey, availabilityProbeTypeId]);
  const currentAvailability = availabilityQuote?.key === availabilityKey ? availabilityQuote : null;
  const availableRooms = isCreateMode && nights > 0
    ? currentAvailability?.counts ?? (availabilityRefresh === 0 ? activeQuote?.availableRoomsByRoomTypeId : null) ?? null
    : null;
  const selectedTypeCounts = watchedRoomRows.reduce<Record<number, number>>((counts, room) => {
    const id = Number(room.roomTypeId);
    if (id > 0) counts[id] = (counts[id] ?? 0) + 1;
    return counts;
  }, {});
  const remainingForType = (id: number, rowIndex?: number) => {
    const count = availableRooms?.[id];
    if (count === undefined) return null;
    const ownSelection = rowIndex !== undefined && Number(watchedRoomRows[rowIndex]?.roomTypeId) === id ? 1 : 0;
    return Math.max(0, count - (selectedTypeCounts[id] ?? 0) + ownSelection);
  };
  const overbookedTypes = isCreateMode && availableRooms
    ? roomTypes.filter((type) => (selectedTypeCounts[type.id] ?? 0) > (availableRooms[type.id] ?? 0))
    : [];
  const batchRemaining = remainingForType(Number(batchRoomTypeId));
  const batchCount = Number(batchQuantity);
  const canAddBatch = isCreateMode && !form.formState.isSubmitting && !isCreated;
  const batchAllowed = canAddBatch && batchRemaining !== null && Number.isInteger(batchCount)
    && batchCount >= 2 && batchCount <= 10 && batchCount <= batchRemaining
    && watchedRoomRows.length + batchCount <= 20;
  const resolvedRoomTotal = activeQuote?.roomTotal ?? null;
  const resolvedInclusionTotal = activeQuote?.inclusionTotal ?? 0;

  const inclusionRooms = activeQuote?.inclusionRooms ?? [];
  const resolvedDeposits = activeQuote?.deposits ?? [];
  const displayedDeposits =
    isViewMode || (mode === "edit" && !roomPricingChanged)
      ? [Number(readOnlyDeposit ?? 0)]
      : isCreateMode && advanceDepositAmount !== undefined
        ? watchedRoomRows.map(() => advanceDepositAmount)
        : resolvedDeposits;
  const totalDeposit = displayedDeposits.reduce(
    (total, deposit) => total + deposit,
    0,
  );

  const roomSubtotal = isViewMode
    ? Number(readOnlyStayTotal ?? 0)
    : mode === "edit" && !roomPricingChanged
      ? Number(readOnlyStayTotal ?? 0)
      : resolvedRoomTotal;
  const { errors, isSubmitting, submitCount } = form.formState;
  const hasBlockingErrors = submitCount > 0 && Object.keys(errors).length > 0;
  const inclusionTotal =
    isViewMode || (mode === "edit" && !pricingChanged)
      ? Number(readOnlyInclusionTotal ?? 0)
      : resolvedInclusionTotal;

  const totalReceived = isCreateMode && collectDepositNow ? totalDeposit : 0;
  const reservationTotal = roomSubtotal;
  const netRoomTotal = roomSubtotal === null
    ? null
    : roomSubtotal - inclusionTotal;
  const totalOutstanding =
    reservationTotal === null ? null : reservationTotal - totalReceived;
  const summaryAmountDisplay = (amount: number | null) =>
    quoteError
      ? "Unavailable"
      : isQuotePending
        ? "Calculating…"
        : amount === null
          ? "-"
          : formatIDR(amount);
  const showFooter = !isViewMode || Boolean(viewFooterActions);
  const nationality = useWatch({ control: form.control, name: "nationality" }) ?? "";
  const selectedNationality = findCountryByName(nationality);

  useEffect(() => {
    if (isViewMode) {
      return;
    }

    watchedRoomRows.forEach((room, index) => {
      const selectedRoomId = Number(room.roomId || 0);

      if (!selectedRoomId) {
        return;
      }

      const rowOptions = getRoomOptions({
        activeRoomBlocks,
        activeReservations,
        allRooms: rooms,
        arrivalDate,
        departureDate,
        roomTypeId: Number(room.roomTypeId || 0),
        selectedRoomIds,
        currentRoomId: selectedRoomId,
      });
      const selectedRoom = rowOptions.find(
        (option) => option.id === selectedRoomId,
      );

      if (!selectedRoom || !selectedRoom.isAvailable) {
        form.setValue(`rooms.${index}.roomId`, "", { shouldValidate: true });
      }
    });
  }, [
    activeRoomBlocks,
    activeReservations,
    arrivalDate,
    departureDate,
    form,
    isViewMode,
    rooms,
    selectedRoomIds,
    watchedRoomRows,
  ]);

  useEffect(() => {
    if (isViewMode) {
      return;
    }

    if (!hasMountedRoomValidation.current) {
      hasMountedRoomValidation.current = true;
      return;
    }

    void form.trigger("rooms");
  }, [form, isViewMode, watchedRoomRows]);

  async function onSubmit() {
    if (isViewMode || isCreated || (isCreateMode && (isQuotePending || quoteError || overbookedTypes.length > 0))) {
      return;
    }

    const formValues = form.getValues();
    const values = {
      ...formValues,
      rooms: formValues.rooms.map((room) => ({
        ...room,
        occupantName:
          isCreateMode && formValues.rooms.length > 1
            ? room.occupantName
            : undefined,
      })),
    };
    const operation = mode === "edit" ? "edit" : "create";
    const result = await safelyRunReservationAction<
      Awaited<ReturnType<typeof createReservation | typeof updateReservation>>
    >(
      () =>
        mode === "edit" && reservationId
          ? updateReservation(reservationId, firstRoomReservationValues(values))
          : createReservation(values, createOrigin),
      operation,
    );

    if (result.ok) {
      if ("reservationNumbers" in result.data) {
        const { reservationNumbers, guestName } = result.data;
        const resLabel =
          reservationNumbers.length > 1
            ? `${reservationNumbers.length} reservations (${reservationNumbers.join(", ")})`
            : `Reservation ${reservationNumbers[0]}`;

        setIsCreated(true);
        // The action creates reservations before attempting deposit collection.
        const { depositCollection } = result.data;
        if (depositCollection && (depositCollection.failures.length > 0 || depositCollection.collected < depositCollection.total)) {
          toast.warning(`${resLabel} created; advance deposit collection needs attention`, {
            duration: Infinity,
            closeButton: true,
            description: (
              <div className="space-y-2">
                <p>The reservations have been saved. {depositCollection.collected} of {depositCollection.total} deposits collected. Do not recreate these reservations. Open each affected reservation to review payments and collect the outstanding deposit.</p>
                <ul className="space-y-1">
                  {depositCollection.failures.map((failure) => (
                    <li key={failure.reservationId}>
                      <Link className="font-medium underline" href={`/app/fo/reservasi/${failure.reservationId}`}>
                        {failure.reservationNo}
                      </Link>: {failure.message}
                    </li>
                  ))}
                </ul>
              </div>
            ),
            action: {
              label: "Review reservations",
              onClick: () => router.push(result.data.redirectUrl),
            },
          });
        } else {
          toast.success(`${resLabel} created for ${guestName}${depositCollection ? `; all ${depositCollection.total} advance deposits collected` : ""}`);
        }
      } else {
        toast.success("Reservation changes saved");
      }
      if (isCreateMode) {
        router.replace(result.data.redirectUrl);
      } else {
        router.push(result.data.redirectUrl);
      }
      return;
    }

    if (!result.ok) {
      const message = result.error;

      if (result.field) {
        const normalizedField = result.field === "advanceDepositAmount"
          ? "advanceDepositAmount"
          : normalizeReservationFieldPath(result.field);
        if (normalizedField) {
          const field = normalizedField as FieldPath<UnifiedReservationInput>;

          form.setError(field, { type: "server", message });

          form.setFocus(field);
        } else {
          toast.error(message);
        }
      } else {
        toast.error(message);
      }
    }
  }

  function onInvalidSubmit(errors: FieldErrors<UnifiedReservationInput>) {

    const firstErrorField = firstReservationErrorField(errors)
      ?? (errors.advanceDepositAmount ? "advanceDepositAmount" : errors.depositMethod ? "depositMethod" : errors.depositReference ? "depositReference" : undefined);
    if (firstErrorField) {
      form.setFocus(firstErrorField as FieldPath<UnifiedReservationInput>);
    }
  }

  const reservationActionHint = hasBlockingErrors ? (
    <p className="font-medium text-red-600">
      Check the fields highlighted in red.
    </p>
  ) : null;
  const reservationActions = (
    <>
      {viewFooterActions}
      {!isViewMode ? (
        <>
          <Button
            type="submit"
            disabled={isCreated || isSubmitting || isQuotePending || Boolean(quoteError) || overbookedTypes.length > 0}
            className="desktop:lg:h-11! desktop:lg:text-sm disabled:opacity-70"
          >
            {isCreated ? "Reservation Created" : isSubmitting ? "Saving..." : submitLabel}
          </Button>
          <Link
            href={returnHref}
            className={`${buttonVariants({ variant: "outline" })} border-slate-300! bg-slate-100! text-slate-900! hover:bg-slate-200! desktop:lg:h-11! desktop:lg:text-sm`}
          >
            Cancel
          </Link>
        </>
      ) : null}
    </>
  );

  if (isViewMode) {
    const roomValue = watchedRoomRows[0];
    const roomType = roomTypes.find(
      (option) => option.id === Number(roomValue?.roomTypeId || 0),
    );
    const allocatedRoom = rooms.find(
      (option) => option.id === Number(roomValue?.roomId || 0),
    );
    const reservationTypeLabel =
      reservationTypeOptions.find(
        (option) => option.value === defaultValues.reservationType,
      )?.label ?? defaultValues.reservationType;
    const arrangementTypeLabel =
      arrangementTypeLabels[defaultValues.arrangementType];
    return (
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 xl:grid-cols-2">
          <ReadOnlySection title="Guest Details">
            <ReadOnlyField label="Full Name" value={defaultValues.fullName} />
            <ReadOnlyField
              label="ID Type"
              value={guestIdTypeLabel(defaultValues.idType || null)}
            />
            <ReadOnlyField
              label="ID Number"
              value={defaultValues.idNumber}
            />
            <ReadOnlyField label="Phone" value={defaultValues.phone} />
            <ReadOnlyField label="Email" value={defaultValues.email} />
            <ReadOnlyField
              label="Nationality"
              value={defaultValues.nationality}
            />
            <ReadOnlyField
              label="Address"
              value={defaultValues.address}
              wide
            />
            <ReadOnlyField
              label="Notes"
              value={defaultValues.notes}
              wide
            />
          </ReadOnlySection>

          <ReadOnlySection title="Stay Dates">
            <ReadOnlyField
              label="Reservation Type"
              value={reservationTypeLabel}
            />
            <ReadOnlyField label="Arrangement" value={arrangementTypeLabel} />
            <ReadOnlyField
              label="Check-in"
              value={defaultValues.arrivalDate}
            />
            <ReadOnlyField
              label="Check-out"
              value={defaultValues.departureDate}
            />
            <ReadOnlyField
              label="Length of Stay"
              value={`${nights} nights`}
            />
          </ReadOnlySection>

          <ReadOnlySection title="Room">
            <ReadOnlyField
              label="Room Type"
              value={
                roomType ? `${roomType.code} — ${roomType.name}` : "Not selected"
              }
            />
            <ReadOnlyField
              label="Room Number"
              value={
                allocatedRoom
                  ? `${allocatedRoom.number} · Floor ${allocatedRoom.floor}`
                  : "Not assigned"
              }
            />
            <ReadOnlyField
              label="Adults"
              value={roomValue?.adults ?? defaultValues.adults}
            />
            <ReadOnlyField
              label="Children"
              value={roomValue?.children ?? defaultValues.children}
            />
            <ReadOnlyField
              label="Room Type Capacity"
              value={roomType ? `${roomType.capacity} guests` : "—"}
            />
          </ReadOnlySection>

          <ReadOnlySection title="Financial Information">
            <ReadOnlyField
              label="Stay Total"
              value={
                readOnlyStayTotal ? formatIDR(readOnlyStayTotal) : "—"
              }
            />
            <ReadOnlyField
              label="Deposit Amount"
              value={formatIDR(totalDeposit)}
            />
          </ReadOnlySection>

          <ReadOnlySection title="Nightly Rate Breakdown">
            {readOnlyNightlySchedule.length > 0 ? (
              readOnlyNightlySchedule.map((night) => (
                <ReadOnlyField
                  key={night.date}
                  label={formatDateID(new Date(`${night.date}T00:00:00.000Z`))}
                  value={formatIDR(night.rateAmount)}
                />
              ))
            ) : (
              <ReadOnlyField
                label="Nightly schedule"
                value="Nightly details are unavailable; the total uses a fixed rate."
                wide
              />
            )}
          </ReadOnlySection>
        </div>

        {showFooter ? (
          <PinnedActionFooter
            hint={
              <p className="text-slate-500">
                Reservation details are displayed in view mode.
              </p>
            }
            actions={viewFooterActions}
          />
        ) : null}
      </div>
    );
  }

  const roomRateDisplay = (index: number) =>
    quoteError
      ? "Unavailable"
      : isQuotePending
        ? "Calculating…"
        : (isCreateMode ? resolvedDeposits[index] : displayedDeposits[index]) !== undefined
          ? formatIDR(isCreateMode ? resolvedDeposits[index] : displayedDeposits[index])
          : "—";
  const reservationSummary = (
    <section
      className={isCreateMode ? "min-w-0" : `${cardClassName} desktop:lg:rounded-none desktop:lg:border-0 desktop:lg:shadow-none`}
    >
      <div className={compactCardHeader}>
        <h2 className={sectionTitleClassName}>Reservation Summary</h2>
      </div>
      <div className={compactCardContent}>
        <dl aria-label="Reservation cost breakdown" className="text-sm">
          <div className={isCreateMode ? "space-y-2" : "space-y-3"}>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-slate-600">Room Total (Net)</dt>
              <dd className="num text-right font-medium text-slate-900">
                {summaryAmountDisplay(netRoomTotal)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-slate-600">Arrangement allocation</dt>
              <dd className="num text-right font-medium text-slate-900">
                {summaryAmountDisplay(inclusionTotal)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-slate-600">Total Extras</dt>
              <dd className="num text-right font-medium text-slate-900">
                {formatIDR(0)}
              </dd>
            </div>
          </div>

          <div className={isCreateMode ? "mt-2 space-y-1 border-t border-slate-200 pt-2" : "mt-4 space-y-3 border-t border-slate-200 pt-4"}>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="font-semibold text-slate-900">Package Total</dt>
              <dd className="num text-right font-semibold text-slate-900">
                {summaryAmountDisplay(reservationTotal)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-slate-600">{isCreateMode ? "Deposit Amount" : "Total Received"}</dt>
              <dd className="num text-right font-medium text-slate-900">
                {isCreateMode ? summaryAmountDisplay(resolvedDeposits.length === watchedRoomRows.length ? totalDeposit : null) : formatIDR(totalReceived)}
              </dd>
            </div>
          </div>

          <div className={isCreateMode ? "mt-2 border-t border-slate-200 pt-2" : "mt-4 border-t border-slate-200 pt-4"}>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="font-semibold text-slate-900">Balance Due</dt>
              <dd className="num text-right font-bold text-slate-900">
                {summaryAmountDisplay(totalOutstanding)}
              </dd>
            </div>
          </div>
        </dl>

        {isCreateMode ? (
          <p className="mt-3 text-xs text-slate-500">
            {collectDepositNow
              ? "Estimated balance after deposit collection on save. No payment recorded yet."
              : "Deposit not collected. Full balance remains due."}
          </p>
        ) : null}
        {quoteError ? (
          <p className="mt-4 text-sm font-medium text-red-600">{quoteError}</p>
        ) : null}
        {pricingChanged && readOnlyStayTotal ? (
          <div className="mt-4 flex items-baseline justify-between gap-3 text-xs text-slate-500">
            <span>Previously locked total</span>
            <span className="num font-medium text-slate-700">
              {formatIDR(readOnlyStayTotal)}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );

  const arrangementField = (
    <div className="grid gap-2">
                      <FormField
                        control={form.control}
                        name="arrangementType"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>
                              Arrangement <RequiredMark />
                            </FormLabel>
                            <FormControl>
                              <select className={selectClassName} {...field}>
                                {arrangementTypeOptions.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label} — {formatIDR(option.price)} / guest / night
                                  </option>
                                ))}
                              </select>
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
      {isCreateMode && arrangementType !== "RO" ? (
        <FormField
          control={form.control}
          name="customMealUnitPrice"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Custom Arrangement Rate (Rp / guest / night)</FormLabel>
              <FormControl>
                <Input {...field} type="number" min={0} max={100_000_000} step="any"
                  value={field.value ?? ""}
                  onChange={(event) => field.onChange(event.target.value === "" ? undefined : Number(event.target.value))}
                  placeholder={formatIDR(arrangementTypeOptions.find((option) => option.value === arrangementType)?.price ?? 0)}
                  className={fieldClassName} disabled={isSubmitting || isCreated} />
              </FormControl>
              <p className="text-xs text-slate-500">Leave blank to use the catalog rate. Allocated within the room package.</p>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
    </div>
  );
  const arrangementBreakdown = (
                    <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-600" aria-label="Estimated arrangement allocation">
                      <span className="font-medium">Arrangement allocation: {summaryAmountDisplay(inclusionTotal)}</span>
                    <div>
                      {isQuotePending ? (
                        <p role="status" className="text-sm text-slate-500">Calculating estimate…</p>
                      ) : quoteError ? (
                        <p className="text-sm font-medium text-red-600">{quoteError}</p>
                      ) : inclusionRooms.length > 0 ? (
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {inclusionRooms.map((room, index) => (
                            <div
                              key={`${index}-${room.pax}-${room.nights}`}
                              className="num flex flex-wrap items-baseline gap-1"
                            >
                              <span>Room {index + 1}: {room.pax} pax × {formatIDR(room.unitPrice)} × {room.nights} nights = {formatIDR(room.total)}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    </div>
  );
  const advanceDepositPanel = (
                <section className="border-b border-slate-200" aria-labelledby="advance-deposit-title" aria-describedby="advance-deposit-help">
                  <div className={compactCardHeader}>
                    <div className="contents">
                      <h2 id="advance-deposit-title" className={sectionTitleClassName}>Advance Deposit</h2>
                      <p id="advance-deposit-help" className="order-last w-full text-xs text-slate-500">
                        Default: first-night rate per room. Mandatory (&gt; Rp 0). Maximum: each room’s package total.
                      </p>
                    </div>
                    <span className="num text-sm font-bold text-slate-900" aria-live="polite">
                      {summaryAmountDisplay(resolvedDeposits.length === watchedRoomRows.length ? totalDeposit : null)}
                    </span>
                  </div>
                  <div className={`${compactCardContent} grid items-start gap-2`}>
                    <FormField
                      control={form.control}
                      name="advanceDepositAmount"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Deposit Amount (Rp per room) <RequiredMark /></FormLabel>
                          <FormControl>
                            <Input {...field} type="number" min={1} step="any" value={field.value ?? ""}
                              onChange={(event) => field.onChange(event.target.value === "" ? undefined : Number(event.target.value))}
                              placeholder={quotedDeposits && defaultDeposit === undefined ? "Varies by room" : "First-night rate"} className={fieldClassName}
                              disabled={isSubmitting || isCreated} aria-describedby={advanceDepositAmount === undefined ? "advance-deposit-help" : "advance-deposit-help deposit-amount-help"} />
                          </FormControl>
                          {advanceDepositAmount === undefined && quotedDeposits && defaultDeposit === undefined ? (
                            <p className="text-xs text-slate-500">
                              {quotedDeposits.map((amount, index) => `Room ${index + 1}: ${formatIDR(amount)}`).join(" · ")}
                            </p>
                          ) : null}
                          {advanceDepositAmount !== undefined ? (
                            <p id="deposit-amount-help" className="text-xs text-slate-500">
                              {formatIDR(advanceDepositAmount)} × {watchedRoomRows.length} rooms = {formatIDR(totalDeposit)}
                            </p>
                          ) : null}
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="collectDepositNow"
                      render={({ field }) => (
                        <FormItem>
                          <div className="flex min-h-11 items-center gap-3">
                            <FormControl>
                              <input
                                type="checkbox"
                                name={field.name}
                                ref={field.ref}
                                checked={field.value ?? false}
                                onBlur={field.onBlur}
                                onChange={(event) => field.onChange(event.target.checked)}

                                className="size-4 accent-emerald-600"
                                disabled={isSubmitting || isCreated}
                              />
                            </FormControl>
                            <FormLabel className="flex min-h-11 flex-1 items-center">Collect advance deposit now</FormLabel>
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {collectDepositNow ? (
                      <div className="grid gap-3 sm:grid-cols-2 desktop:xl:grid-cols-1">
                        <FormField
                          control={form.control}
                          name="depositMethod"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Payment Method <RequiredMark /></FormLabel>
                              <FormControl>
                                <select
                                  {...field}
                                  value={field.value ?? ""}
                                  onChange={(event) => field.onChange(event.target.value || undefined)}
                                  className={selectClassName}
                                  aria-required="true"
                                  disabled={isSubmitting || isCreated}
                                >
                                  <option value="">Select a payment method</option>
                                  <option value="CASH">Cash</option>
                                  <option value="TRANSFER">Bank Transfer</option>
                                  <option value="CARD">Payment Card</option>
                                </select>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="depositReference"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Payment Reference {depositMethod === "TRANSFER" ? <RequiredMark /> : "(optional)"}</FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  value={field.value ?? ""}
                                  className={fieldClassName}
                                  maxLength={100}
                                  aria-required={depositMethod === "TRANSFER"}
                                  disabled={isSubmitting || isCreated}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    ) : null}
                  </div>
                </section>
  );

  const guestDetailsSection = (
            <section className={formSectionClassName} aria-labelledby="guest-data-title">
              <div className={compactCardHeader}>
                <h2 id="guest-data-title" className={sectionTitleClassName}>
                  Guest Details
                </h2>
                {isCreateMode && (
                  <GuestLookupDialog
                    disabled={isSubmitting}
                    onSelect={(guest) => {
                      const options = { shouldDirty: true, shouldValidate: true };
                      form.setValue("guestId", guest.id, options);
                      form.setValue("fullName", guest.fullName, options);
                      form.setValue("idType", guest.idType ?? "", options);
                      form.setValue("idNumber", guest.idNumber ?? "", options);
                      form.setValue("phone", guest.phone ?? "", options);
                      form.setValue("email", guest.email ?? "", options);
                      form.setValue("address", guest.address ?? "", options);
                      form.setValue("nationality", guest.nationality ?? "", options);
                    }}
                  />
                )}
              </div>
              <div className={compactCardContent}>
                {isCreateMode && guestId != null && (
                  <div className="mb-4 flex flex-wrap items-center gap-2">
                    <span role="status" className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                      Selected existing guest (#{guestId})
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => form.setValue("guestId", null, { shouldDirty: true, shouldValidate: true })}
                    >
                      Unlink (create new guest)
                    </Button>
                    <p className="w-full text-xs text-slate-600">
                      Saving updates this guest’s profile. Unlink to create a separate guest.
                    </p>
                  </div>
                )}
                <div className={isCreateMode ? "grid items-start gap-2 sm:grid-cols-2 xl:grid-cols-4" : "grid gap-3.5 md:grid-cols-2"}>
                  <FormField
                    control={form.control}
                    name="fullName"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          Full Name <RequiredMark />
                        </FormLabel>
                        <FormControl>
                          <Input
                            className={fieldClassName}
                            placeholder="Name as shown on ID"
                            readOnly={isViewMode}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="phone"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Phone Number {isCreateMode ? <RequiredMark /> : null}</FormLabel>
                        <FormControl>
                          <Input
                            className={fieldClassName}
                            aria-required={isCreateMode}
                            inputMode="tel"
                            autoComplete="tel"
                            placeholder="Example: 0812 3456 7890"
                            readOnly={isViewMode}
                            {...field}
                            value={field.value ?? ""}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                <div className={isCreateMode ? "contents" : "md:col-span-2"}>
                  <div className={isCreateMode ? "contents" : "grid gap-3.5 md:grid-cols-2"}>
                  <FormField
                    control={form.control}
                    name="idType"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          ID Type {isCreateMode ? "(optional)" : null}
                        </FormLabel>
                        <FormControl>
                          <select className={selectClassName} {...field}>
                            <option value="">
                              {isCreateMode ? "Select ID type" : "Not selected"}
                            </option>
                            {guestIdTypeOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="idNumber"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>ID Number {isCreateMode ? "(optional)" : null}</FormLabel>
                        <FormControl>
                          <Input
                            className={fieldClassName}
                            aria-describedby={isCreateMode ? "optional-id-help" : undefined}
                            placeholder="ID number"
                            readOnly={isViewMode}
                            {...field}
                          />
                        </FormControl>
                        {isCreateMode ? <p id="optional-id-help" className="text-xs text-slate-500">ID required before check-in.</p> : null}
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Email</FormLabel>
                        <FormControl>
                          <Input
                            type="email"
                            className={fieldClassName}
                            placeholder="name@example.com"
                            readOnly={isViewMode}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="nationality"
                    render={({ field, fieldState }) => (
                      <FormItem>
                        <FormLabel>Nationality</FormLabel>
                        <FormControl>
                          <CountryCombobox
                            ariaLabel="Nationality"
                            countries={countries}
                            value={selectedNationality}
                            invalid={fieldState.invalid}
                            onValueChangeAction={(country) => field.onChange(country.name)}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className={isCreateMode ? "min-w-0" : "md:col-span-2"}>
                    <FormField
                      control={form.control}
                      name="address"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Address</FormLabel>
                          <FormControl>
                            <Textarea
                              className={cn(textareaClassName, isCreateMode && "h-11 min-h-11 resize-y field-sizing-fixed")}
                              rows={isCreateMode ? 1 : undefined}
                              placeholder="Address as shown on ID"
                              readOnly={isViewMode}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className={isCreateMode ? "min-w-0" : "md:col-span-2"}>
                    <FormField
                      control={form.control}
                      name="notes"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Notes (optional)</FormLabel>
                          <FormControl>
                            <Textarea
                              className={cn(textareaClassName, isCreateMode && "h-11 min-h-11 resize-y field-sizing-fixed")}
                              rows={isCreateMode ? 1 : undefined}
                              placeholder="Special requests, late arrival, or reservation notes."
                              readOnly={isViewMode}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  </div>
                </div>
                </div>
              </div>
            </section>
  );

  return (
    <Form {...form}>
      <form
        id="reservation-form"
        noValidate={isCreateMode}
        onSubmit={(event) => form.handleSubmit(onSubmit, onInvalidSubmit)(event)}
        className={cn(
          "flex flex-col gap-4 [&_button]:min-h-11 [&_button]:min-w-11 [&_a]:min-h-11 [&_[data-slot=form-item]]:min-w-0",
          isCreateMode && "gap-2 [&_[data-slot=form-item]]:gap-1 [&_label]:text-xs [&_h2]:text-sm [&_input]:text-[13px] [&_select]:text-[13px] [&_textarea]:text-[13px] [&_button]:text-[13px] [&_[data-slot=input]]:min-h-11",
        )}
      >
          <div className={cn("grid", isCreateMode ? "gap-2 items-start desktop:xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]" : "gap-4 items-start desktop:lg:grid-cols-[minmax(0,1fr)_360px]")}>
            <div className={isCreateMode ? "min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white shadow-sm" : "flex min-w-0 flex-col gap-4 desktop:lg:pt-px"}>
            <section className={formSectionClassName} aria-labelledby="stay-details-title">
              <div className={compactCardHeader}>
                <h2 id="stay-details-title" className={sectionTitleClassName}>
                  Stay Details
                </h2>
                {isCreateMode ? <span className="num text-xs font-medium text-slate-500">{nights} nights</span> : null}
              </div>
              <div className={compactCardContent}>
                <div className={cn("grid items-start", isCreateMode ? "gap-2 sm:grid-cols-2 xl:grid-cols-4" : "gap-3.5 desktop:xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)]")}>
                  <FormField
                    control={form.control}
                    name="reservationType"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          Reservation Type <RequiredMark />
                        </FormLabel>
                        <FormControl>
                          <select className={selectClassName} disabled={isViewMode} {...field}>
                            {reservationTypeOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className={isCreateMode ? "contents" : "grid items-start gap-3.5 sm:grid-cols-2"}>
                  <FormField
                    control={form.control}
                    name="arrivalDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          Arrival <RequiredMark />
                        </FormLabel>
                        <FormControl>
                          <Input
                            type="date"
                            className={fieldClassName}
                            readOnly={isViewMode}
                            {...field}
                            onChange={(event) => {
                              const nextArrival = event.target.value;
                              field.onChange(nextArrival);

                              if (isViewMode || !nextArrival) {
                                return;
                              }

                              const currentDeparture = form.getValues("departureDate");

                              if (!currentDeparture || currentDeparture <= nextArrival) {
                                const bumped = dayAfter(nextArrival);

                                if (bumped) {
                                  form.setValue("departureDate", bumped, {
                                    shouldValidate: true,
                                  });
                                }
                              }
                            }}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className={cn("order-last items-center justify-center sm:col-span-2", isCreateMode ? "hidden" : "flex")}>
                    <span className="num rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-slate-600">
                      {nights} nights
                    </span>
                  </div>

                  <FormField
                    control={form.control}
                    name="departureDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          Departure <RequiredMark />
                        </FormLabel>
                        <FormControl>
                          <Input
                            type="date"
                            className={fieldClassName}
                            readOnly={isViewMode}
                            min={minDeparture}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  </div>
                  {isCreateMode ? arrangementField : null}
                </div>
                {isCreateMode ? arrangementBreakdown : null}
              </div>
            </section>

            {!isCreateMode ? guestDetailsSection : null}

            <section className={formSectionClassName} aria-labelledby="rooms-title">
              <div className={compactCardHeader}>
                <h2 id="rooms-title" className={sectionTitleClassName}>
                  Room
                </h2>

              </div>

              <div className={cn(compactCardContent, "flex flex-col", isCreateMode ? "gap-2" : "gap-3")}>
                {roomsFieldArray.fields.map((roomField, index) => {
                  const rowValue = watchedRoomRows[index];
                  const rowRoomTypeId = Number(rowValue?.roomTypeId || 0);
                  const rowRoomId = Number(rowValue?.roomId || 0);
                  const rowRoomType = roomTypes.find(
                    (roomType) => roomType.id === rowRoomTypeId,
                  );
                  const rowTotalGuests =
                    Number(rowValue?.adults || 0) + Number(rowValue?.children || 0);
                  const rowRoomOptions = getRoomOptions({
                    activeRoomBlocks,
                    activeReservations,
                    allRooms: rooms,
                    arrivalDate,
                    departureDate,
                    roomTypeId: rowRoomTypeId,
                    selectedRoomIds,
                    currentRoomId: rowRoomId,
                  });

                  return (
                    <div
                      key={roomField.id}
                      className={cn(isCreateMode && roomsFieldArray.fields.length === 1 ? "min-w-0" : "rounded-lg border border-slate-200 bg-slate-50/70", isCreateMode ? roomsFieldArray.fields.length > 1 && "p-3" : "p-4")}
                    >
                      <div className={cn("items-center justify-between gap-3", isCreateMode && roomsFieldArray.fields.length === 1 ? "hidden" : "flex", isCreateMode ? "mb-3" : "mb-4")}>
                        <div className="text-sm font-semibold text-slate-800">
                          Room {index + 1}
                          {rowRoomType ? (
                            <span className="ml-2 text-xs font-normal text-slate-500">
                              {rowTotalGuests || 0}/{rowRoomType.capacity} guests
                            </span>
                          ) : null}
                        </div>
                        {isCreateMode && roomsFieldArray.fields.length > 1 ? (
                          <button
                            type="button"
                            className={iconButtonClassName}
                            disabled={roomsFieldArray.fields.length <= 1}
                            aria-label={`Remove room ${index + 1}`}
                            title={`Remove room ${index + 1}`}
                            onClick={() => {
                              if (roomsFieldArray.fields.length === 2) {
                                const remainingIndex = index === 0 ? 1 : 0;
                                form.setValue(`rooms.${remainingIndex}.occupantName`, "", {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                });
                              }
                              roomsFieldArray.remove(index);
                            }}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>

                      {isCreateMode && overbookedTypes.some((type) => type.id === rowRoomTypeId) ? (
                        <p role="alert" className="mb-4 text-sm font-medium text-red-600">
                          {availableRooms?.[rowRoomTypeId] === 0 ? "Selected room type is sold out." : "Selected room type exceeds availability."} {selectedTypeCounts[rowRoomTypeId]} selected across all rows; {availableRooms?.[rowRoomTypeId] ?? 0} available. Change the type or remove rooms before saving.
                        </p>
                      ) : null}
                      {isCreateMode && roomsFieldArray.fields.length > 1 ? (
                        <FormField
                          control={form.control}
                          name={`rooms.${index}.occupantName`}
                          render={({ field }) => (
                            <FormItem className="mb-4">
                              <FormLabel>Guest / Room Occupant Name</FormLabel>
                              <FormControl>
                                <Input
                                  className={fieldClassName}
                                  placeholder="Same as lead guest"
                                  maxLength={100}
                                  {...field}
                                  value={field.value ?? ""}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      ) : null}

                      <div className={cn("grid items-start md:grid-cols-2", isCreateMode ? "gap-2 xl:grid-cols-6" : "gap-3 desktop:min-[1400px]:grid-cols-12")}>
                        <FormField
                          control={form.control}
                          name={`rooms.${index}.roomTypeId`}
                          render={({ field }) => (
                            <FormItem className={isCreateMode ? "xl:col-span-2" : "desktop:min-[1400px]:col-span-3"}>
                              <FormLabel>
                                Room Type <RequiredMark />
                              </FormLabel>
                              <FormControl>
                                <select
                                  className={selectClassName}
                                  disabled={isViewMode}
                                  {...field}
                                  onChange={(event) => {
                                    field.onChange(event.target.value);

                                    if (!isViewMode) {
                                      form.setValue(`rooms.${index}.roomId`, "", {
                                        shouldValidate: true,
                                      });
                                    }
                                  }}
                                >
                                  <option value="">Select room type</option>
                                  {roomTypes.map((roomType) => {
                                    const remaining = remainingForType(roomType.id, index);
                                    return (
                                      <option key={roomType.id} value={String(roomType.id)} disabled={isCreateMode && remaining === 0}>
                                        {roomType.code} - {roomType.name} - {roomType.capacity} guests - {formatIDR(roomType.baseRate)}/night
                                        {isCreateMode ? remaining === null ? " — Availability pending" : remaining === 0 ? " — Sold out / selected in other rows" : ` — ${remaining} available` : ""}
                                      </option>
                                    );
                                  })}
                                </select>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name={`rooms.${index}.roomId`}
                          render={({ field }) => {
                            const selectedRoomOption = rowRoomOptions.find(
                              (opt) => String(opt.id) === String(field.value),
                            );

                            return (
                              <FormItem className={isCreateMode ? "xl:col-span-2" : "desktop:min-[1400px]:col-span-3"}>
                                <FormLabel>Room</FormLabel>
                                <FormControl>
                                  <select
                                    className={selectClassName}
                                    disabled={isViewMode || !rowRoomTypeId}
                                    {...field}
                                  >
                                    <option value="">Not assigned</option>
                                    {rowRoomOptions.map((room) => {
                                      const reason = room.status === "OOO"
                                        ? " / Out of Order"
                                        : room.block
                                        ? ` / 🚫 ${roomBlockedMessage(room.block)}`
                                        : !room.isAvailable
                                        ? " / ⚠️ Occupied by another reservation"
                                        : room.status === "VC"
                                        ? " / Ready for Use"
                                        : room.status === "VD"
                                        ? " / Cleaning Required"
                                        : "";

                                      return (
                                        <option
                                          key={room.id}
                                          value={String(room.id)}
                                          disabled={!room.isAvailable}
                                        >
                                          Room {room.number} · {bedTypeLabels[room.bedType]} · Floor {room.floor} · [{room.status}]{reason}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </FormControl>
                                {selectedRoomOption?.status ? (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                                    <span className="text-slate-500">Physical status:</span>
                                    <span
                                      className={cn(
                                        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold border",
                                        selectedRoomOption.status === "VC" &&
                                          "border-emerald-200 bg-emerald-50 text-emerald-700",
                                        selectedRoomOption.status === "VD" &&
                                          "border-amber-200 bg-amber-50 text-amber-700",
                                        (selectedRoomOption.status === "OC" ||
                                          selectedRoomOption.status === "OD") &&
                                          "border-blue-200 bg-blue-50 text-blue-700",
                                        selectedRoomOption.status === "OOO" &&
                                          "border-red-200 bg-red-50 text-red-700",
                                      )}
                                    >
                                      {roomOperationalStatusLabels[selectedRoomOption.status] ??
                                        selectedRoomOption.status}
                                    </span>
                                    {selectedRoomOption.status === "VD" && (
                                      <span className="text-[11px] text-amber-700">
                                        (Housekeeping cleaning required)
                                      </span>
                                    )}
                                  </div>
                                ) : null}
                                <FormMessage />
                              </FormItem>
                            );
                          }}
                        />

                        <FormField
                          control={form.control}
                          name={`rooms.${index}.adults`}
                          render={({ field }) => (
                            <FormItem className={cn(!isCreateMode && "desktop:min-[1400px]:col-span-2")}>
                              <FormLabel>
                                Adults <RequiredMark />
                              </FormLabel>
                              <FormControl>
                                <Input
                                  type="number"
                                  min={1}
                                  step={1}
                                  className={fieldClassName}
                                  readOnly={isViewMode}
                                  {...field}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name={`rooms.${index}.children`}
                          render={({ field }) => (
                            <FormItem className={cn(!isCreateMode && "desktop:min-[1400px]:col-span-2")}>
                              <FormLabel>
                                Children <RequiredMark />
                              </FormLabel>
                              <FormControl>
                                <Input
                                  type="number"
                                  min={0}
                                  step={1}
                                  className={fieldClassName}
                                  readOnly={isViewMode}
                                  {...field}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        {isCreateMode ? (
                          <>
                            <FormField
                              control={form.control}
                              name={`rooms.${index}.customRate`}
                              render={({ field }) => {
                                const standardRate = activeQuote?.standardFirstNightRates[index] ?? 0;
                                const customRateNum = Number(field.value);
                                const validCustomRate = Boolean(field.value?.trim()) && Number.isInteger(customRateNum) && customRateNum >= 0 && customRateNum <= 100_000_000;
                                const discountPct = validCustomRate && standardRate > 0
                                  ? Math.round(((standardRate - customRateNum) / standardRate) * 100)
                                  : 0;
                                return (
                                <FormItem className="xl:col-span-3">
                                  <FormLabel>Custom Rate (Rp / night)</FormLabel>
                                  <FormControl>
                                    <Input
                                      {...field}
                                      value={field.value ?? ""}
                                      type="number"
                                      min={0}
                                      max={100_000_000}
                                      step={1}
                                      placeholder="Standard rate"
                                      className={fieldClassName}
                                      aria-describedby={`custom-rate-hint-${index}`}
                                    />
                                  </FormControl>
                                  <p id={`custom-rate-hint-${index}`} className="text-xs text-slate-500" role="status">
                                    {activeQuote?.standardFirstNightRates[index] !== undefined ? (
                                      <>
                                        First night: {formatIDR(activeQuote.standardFirstNightRates[index])}.
                                        {field.value?.trim() && Number.isFinite(Number(field.value)) ? (
                                          <> Difference: {formatIDR(Number(field.value) - activeQuote.standardFirstNightRates[index])} / night compared with the first night. The custom rate applies to all nights.</>
                                        ) : " Standard rates may vary by night."}
                                      </>
                                    ) : isQuotePending ? "Calculating standard rate…" : "Select room type and dates for rates."}
                                  </p>
                                  {discountPct >= 30 && (
                                    <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800" role="alert">
                                      <span className="font-semibold">High Discount Warning:</span> This custom rate represents a {discountPct}% discount from the standard first-night rate ({formatIDR(standardRate)}). Ensure supervisor approval is documented in the reason field.
                                    </div>
                                  )}
                                  <FormMessage />
                                </FormItem>
                                );
                              }}
                            />
                            <FormField
                              control={form.control}
                              name={`rooms.${index}.customRateReason`}
                              render={({ field }) => (
                                <FormItem className="xl:col-span-3">
                                  <FormLabel>Rate reason (optional)</FormLabel>
                                  <FormControl>
                                    <Input
                                      {...field}
                                      value={field.value ?? ""}
                                      maxLength={255}
                                      placeholder="Example: contracted rate"
                                      className={fieldClassName}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </>
                        ) : null}
                        <div className={cn("md:col-span-2", isCreateMode ? "hidden" : "desktop:min-[1400px]:col-span-2")}>
                          <p className="text-sm font-medium text-slate-700">{isCreateMode ? "First-night rate" : "Room rate"}</p>
                          <div
                            role="status"
                            className="num mt-2 flex min-h-11 items-center text-sm font-semibold text-slate-900 desktop:min-h-10"
                          >
                            {roomRateDisplay(index)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {isCreateMode ? (
                  <div>
                    <div className="grid items-end gap-2 border-t border-slate-200 pt-2 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_96px_auto_auto_auto]">
                      <div className="space-y-1">
                        <label htmlFor="batch-room-type" className="text-sm font-medium text-slate-700">Batch Room Type</label>
                        <select id="batch-room-type" className={selectClassName} value={batchRoomTypeId} onChange={(event) => setBatchRoomTypeId(event.target.value)} disabled={isSubmitting || isCreated}>
                          <option value="">Select room type</option>
                          {roomTypes.map((type) => {
                            const remaining = remainingForType(type.id);
                            return <option key={type.id} value={String(type.id)} disabled={remaining !== null && remaining < 2}>{type.code} — {type.name} — {remaining === null ? "Availability pending" : remaining === 0 ? "Sold out / already selected" : `${remaining} available to add`}</option>;
                          })}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="batch-room-quantity" className="text-sm font-medium text-slate-700">Qty (2–10)</label>
                        <Input id="batch-room-quantity" className={fieldClassName} type="number" min={2} max={10} step={1} value={batchQuantity} onChange={(event) => setBatchQuantity(event.target.value)} disabled={isSubmitting || isCreated} aria-describedby="batch-room-help" />
                      </div>

                      <Button type="button" variant="outline" disabled={!batchAllowed} onClick={() => {
                        if (!batchAllowed) return;
                        roomsFieldArray.append(Array.from({ length: batchCount }, () => ({
                          roomTypeId: batchRoomTypeId, roomId: "", adults: "1", children: "0",
                          occupantName: "", customRate: "", customRateReason: "",
                        })));
                      }}>
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add Rooms
                      </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isSubmitting || isCreated || watchedRoomRows.length >= 20}
                      onClick={() =>
                        roomsFieldArray.append({
                          roomTypeId: "",
                          roomId: "",
                          adults: "1",
                          children: "0",
                          occupantName: "",
                          customRate: "",
                          customRateReason: "",
                        })
                      }
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Add Single
                    </Button>
                    <Button type="button" variant="ghost" disabled={isSubmitting || isCreated || nights <= 0} onClick={() => setAvailabilityRefresh((value) => value + 1)} aria-label="Refresh Availability">Refresh</Button>
                    </div>
                    <p id="batch-room-help" className="mt-1 text-xs text-slate-500" role="status">
                      {watchedRoomRows.length}/20 rooms selected. Existing rooms are kept.
                      {batchRoomTypeId && batchRemaining !== null ? ` ${batchRemaining} more available for this type.` : " Select stay dates to check availability."}
                      {batchRoomTypeId && !batchAllowed ? " Choose a quantity within availability and the total room limit." : ""}
                    </p>
                    {currentAvailability?.error && !availableRooms ? <p role="alert" className="text-sm text-red-600">Availability unavailable: {currentAvailability.error} Retry with Refresh Availability.</p> : null}
                  </div>
                ) : null}
              </div>
            </section>

            {isCreateMode ? guestDetailsSection : null}
            </div>

            {isCreateMode ? (
              <aside className="min-w-0 rounded-lg border border-slate-200 bg-white shadow-sm desktop:xl:sticky desktop:xl:top-(--reservation-aside-top-offset) desktop:xl:flex desktop:xl:max-h-(--reservation-aside-max-height) desktop:xl:flex-col desktop:xl:overflow-hidden" style={reservationAsideStyle}>
                <div className="desktop:xl:min-h-0 desktop:xl:flex-1 desktop:xl:overflow-y-auto">
                  {advanceDepositPanel}
                  {reservationSummary}
                </div>
                {showFooter ? (
                  <div className="border-t border-slate-200 p-2 desktop:xl:shrink-0">
                    {reservationActionHint ? <div className="mb-2 text-xs">{reservationActionHint}</div> : null}
                    <div className="flex flex-col gap-2 [&>*]:w-full">{reservationActions}</div>
                  </div>
                ) : null}
              </aside>
            ) : (
            <aside
              className={cn(
                "contents desktop:lg:flex desktop:lg:min-w-0 desktop:lg:self-start desktop:lg:flex-col desktop:lg:rounded-lg desktop:lg:border desktop:lg:border-slate-200 desktop:lg:bg-white desktop:lg:shadow-sm",
                isCreateMode
                  ? "desktop:xl:sticky desktop:xl:top-(--reservation-aside-top-offset) desktop:xl:max-h-(--reservation-aside-max-height) desktop:xl:overflow-hidden"
                  : "desktop:lg:sticky desktop:lg:top-(--reservation-aside-top-offset) desktop:lg:max-h-(--reservation-aside-max-height) desktop:lg:overflow-hidden",
              )}
              style={reservationAsideStyle}
            >
              <div className="desktop:lg:hidden">{reservationSummary}</div>
              <div className={cn(
                "hidden desktop:lg:block",
                isCreateMode
                  ? "desktop:xl:min-h-0 desktop:xl:flex-1 desktop:xl:overflow-y-auto"
                  : "desktop:lg:min-h-0 desktop:lg:flex-1 desktop:lg:overflow-y-auto",
              )}>
                {reservationSummary}
              </div>

              {showFooter ? (
                <PinnedActionFooter
                  hint={reservationActionHint}
                  actions={reservationActions}
                  actionsClassName={cn("desktop:lg:flex-col desktop:lg:gap-3 desktop:lg:py-4 desktop:lg:[&>*]:w-full desktop:lg:[&>*]:flex-none", isCreateMode ? "desktop:lg:px-3" : "desktop:lg:px-5")}
                  className="static desktop:sticky desktop:lg:shrink-0 desktop:lg:border-t desktop:lg:border-slate-200 desktop:lg:[&>div]:rounded-none desktop:lg:[&>div]:border-0 desktop:lg:[&>div]:shadow-none"
                  desktopPanel
                />
              ) : null}
            </aside>
            )}
          </div>
      </form>
    </Form>
  );
}

export function getRoomOptions({
  activeRoomBlocks,
  activeReservations,
  allRooms,
  arrivalDate,
  departureDate,
  roomTypeId,
  selectedRoomIds,
  currentRoomId,
}: {
  activeRoomBlocks: RoomBlockSummary[];
  activeReservations: ActiveReservation[];
  allRooms: RoomOption[];
  arrivalDate: string;
  departureDate: string;
  roomTypeId: number;
  selectedRoomIds: number[];
  currentRoomId: number;
}) {
  return allRooms
    .filter((room) => room.roomTypeId === roomTypeId)
    .map((room) => {
      const isOverlapping = activeReservations.some(
        (reservation) =>
          reservation.roomId === room.id &&
          overlapsStay(reservation, arrivalDate, departureDate),
      );
      const isSelectedElsewhere =
        currentRoomId !== room.id && selectedRoomIds.includes(room.id);

      const block = findOverlappingRoomBlock(activeRoomBlocks, room.id, { startDate: arrivalDate, endDate: departureDate });
      return {
        ...room,
        block,
        isAvailable: room.status !== "OOO" && !block && !isOverlapping && !isSelectedElsewhere,
      };
    });
}
