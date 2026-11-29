import {
  FolioStatus,
  ReservationStatus,
  type ArticleType,
} from "@prisma/client";
import { AlertTriangle, CheckCircle2, Download, Undo2 } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { buttonVariants } from "@/components/ui/button";
import {
  absoluteBalanceLabel,
  billBalanceAmountLabel,
  billBalanceLabel,
  checkoutBalanceHeading,
  folioBalanceState,
  refundDueNote,
} from "@/lib/folio-balance-display";
import { formatDateID, formatDateTimeID, formatIDR } from "@/lib/format";
import { computeFolioTotals } from "@/lib/folio-totals";
import { prisma } from "@/lib/prisma";
import {
  buildPendingStayChargeLines,
  type PendingStayChargeLine,
  StayChargePostingError,
  STAY_CHARGE_ARTICLE_CODES,
} from "@/lib/stay-charges";
import { CompleteCheckoutForm, FinalPaymentForm } from "./checkout-forms";
import { checkoutFailure, checkoutStayChargeFailure } from "./errors";

export const dynamic = "force-dynamic";

type CheckOutPageProps = {
  params: Promise<{ folioId: string }>;
};

type ChargeLineItem = {
  id: number;
  description: string;
  quantity: { toString(): string };
  unitPrice: { toString(): string };
  amount: { toString(): string };
  postedAt: Date;
  article: {
    name: string;
    type: ArticleType;
  };
  postedBy: {
    fullName: string;
  };
  fbOrder: {
    orderNo: string;
  } | null;
};

type PreviewFolio = {
  folioNo: string;
  reservation: {
    guest: { fullName: string };
    room: { number: string } | null;
    roomType: { name: string };
    arrivalDate: Date;
    departureDate: Date;
  };
  lineItems: ChargeLineItem[];
};

type PreviewSettings = {
  hotelName: string;
  address: string | null;
  serviceChargePercent: { toString(): string } | number;
  taxPercent: { toString(): string } | number;
};

function dateLabel(date: Date) {
  return formatDateID(date);
}

function dateTimeLabel(date: Date) {
  return formatDateTimeID(date);
}

function descriptionLabel(lineItem: ChargeLineItem) {
  const base = lineItem.description || lineItem.article.name;

  return lineItem.fbOrder ? `${base} - Order ${lineItem.fbOrder.orderNo}` : base;
}

function StepCard({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 text-slate-700 sm:px-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {meta ? <span className="text-xs font-medium text-slate-500">{meta}</span> : null}
      </div>
      {children}
    </section>
  );
}

function SummaryRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className={strong ? "text-slate-900 font-semibold" : "text-slate-500"}>
        {label}
      </span>
      <span
        className={`text-right ${strong ? "font-semibold text-slate-900" : "font-medium text-slate-700"}`}
      >
        {value}
      </span>
    </div>
  );
}

function MetricBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-slate-200 p-3 first:border-b sm:first:border-r sm:first:border-b-0">
      <div className="text-xs font-medium text-slate-500">
        {label}
      </div>
      <div className="mt-1 break-words text-xl font-bold tabular-nums text-slate-900">
        {value}
      </div>
    </div>
  );
}

function ZeroBalanceNotice({ balance }: { balance: number }) {
  const balanceState = folioBalanceState(balance);

  if (balanceState === "due") {
    return (
      <div className="mt-3 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <div className="font-semibold text-sm">{checkoutBalanceHeading(balance)}</div>
          <div className="mt-1 text-xs text-red-600">
            Record the final payment in step 2 before completing check-out.
          </div>
        </div>
      </div>
    );
  }

  if (balanceState === "credit") {
    return (
      <div className="mt-3 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <div className="font-semibold text-sm">{checkoutBalanceHeading(balance)}</div>
          <div className="mt-1 text-xs text-amber-700">{refundDueNote(balance)}</div>
          <div className="mt-1 text-xs text-amber-700">
            Check-out can be confirmed in step 3.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800">
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <div className="font-semibold text-sm">{checkoutBalanceHeading(balance)}</div>
        <div className="mt-1 text-xs text-emerald-700">
          Check-out can be confirmed in step 3.
        </div>
      </div>
    </div>
  );
}

function PreviewBill({
  folio,
  settings,
  totals,
  pendingLines,
}: {
  folio: PreviewFolio;
  settings: PreviewSettings;
  totals: ReturnType<typeof computeFolioTotals>;
  pendingLines: PendingStayChargeLine[];
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="bg-slate-50 border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700 sm:px-5">
        {"Preview Bill"}
      </div>
      <div className="p-4 text-sm sm:p-5">
        <div className="border-b border-slate-100 pb-3 text-center">
          <div className="text-sm font-bold uppercase text-slate-800">
            {settings.hotelName}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {settings.address}
          </div>
        </div>

        <div className="space-y-1 py-3">
          <SummaryRow label="Folio" value={folio.folioNo} />
          <SummaryRow label="Guest" value={folio.reservation.guest.fullName} />
          <SummaryRow
            label="Room"
            value={`${folio.reservation.room?.number ?? "-"} / ${folio.reservation.roomType.name}`}
          />
          <SummaryRow
            label="Period"
            value={`${dateLabel(folio.reservation.arrivalDate)} - ${dateLabel(
              folio.reservation.departureDate,
            )}`}
          />
        </div>

        <div className="border-t border-slate-100 pt-3">
          {folio.lineItems.map((lineItem) => (
            <SummaryRow
              key={lineItem.id}
              label={descriptionLabel(lineItem)}
              value={formatIDR(lineItem.amount.toString())}
            />
          ))}
          {pendingLines.map((line, index) => (
            <SummaryRow
              key={`pending-${index}`}
              label={`${line.description} (not yet posted)`}
              value={formatIDR(line.amount.toString())}
            />
          ))}
          <SummaryRow
            label={`Service charge ${Number(settings.serviceChargePercent)}%`}
            value={formatIDR(totals.serviceCharge)}
          />
          <SummaryRow
            label={`VAT ${Number(settings.taxPercent)}%`}
            value={formatIDR(totals.tax)}
          />
        </div>

        <div className="mt-2 border-t border-slate-200 pt-3">
          <SummaryRow label="TOTAL" value={formatIDR(totals.totalCharges)} strong />
          <SummaryRow label="Paid" value={`-${formatIDR(totals.totalPaid)}`} />
          <div className="flex items-center justify-between gap-3 py-1.5 font-semibold text-slate-900">
            <span>{billBalanceLabel(totals.balance)}</span>
            <span className="text-right">{billBalanceAmountLabel(totals.balance)}</span>
          </div>
          {folioBalanceState(totals.balance) === "credit" ? (
            <div className="pt-1 text-xs text-amber-600">
              {refundDueNote(totals.balance)}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function ErrorState({ message }: { message: string }) {
  return (
    <main className="min-h-screen bg-slate-50 px-5 py-4 text-slate-900 md:px-6 md:py-5">
      <StepCard title="Check-out blocked">
        <div className="p-5 text-sm text-red-600" role="alert">
          {message}
        </div>
      </StepCard>
    </main>
  );
}

export default async function CheckOutPage({ params }: CheckOutPageProps) {
  const { folioId } = await params;
  const parsedFolioId = Number(folioId);

  if (!Number.isInteger(parsedFolioId) || parsedFolioId <= 0) {
    notFound();
  }

  const [folio, settings, stayChargeArticles] = await Promise.all([
    prisma.folio.findUnique({
      where: { id: parsedFolioId },
      include: {
        reservation: {
          include: {
            guest: { select: { fullName: true } },
            room: { select: { number: true } },
            roomType: { select: { code: true, name: true } },
            reservationNights: {
              select: {
                id: true,
                reservationId: true,
                date: true,
                rateAmount: true,
                mealPlan: true,
                mealPax: true,
                mealUnitPrice: true,
                mealAmount: true,
              },
              orderBy: { date: "asc" },
            },
          },
        },
        lineItems: {
          include: {
            article: true,
            postedBy: { select: { fullName: true } },
            fbOrder: { select: { orderNo: true } },
          },
          orderBy: { postedAt: "desc" },
        },
        payments: true,
      },
    }),
    prisma.hotelSettings.findUnique({ where: { id: 1 } }),
    prisma.article.findMany({
      where: { code: { in: [...STAY_CHARGE_ARTICLE_CODES] } },
      select: { id: true, code: true, name: true, type: true, defaultPrice: true },
    }),
  ]);

  if (!folio) {
    return (
      <ErrorState message={checkoutFailure("FOLIO_NOT_FOUND").error} />
    );
  }

  if (!settings) {
    return (
      <ErrorState message={checkoutFailure("SETTINGS_UNAVAILABLE").error} />
    );
  }

  const isClosed = folio.status === FolioStatus.CLOSED;
  const isCheckoutAllowed =
    folio.status === FolioStatus.OPEN &&
    folio.reservation.status === ReservationStatus.CHECKED_IN;

  // Project the stay charges the night audit has not yet posted for the nights
  // already stayed, so the screen shows the true amount owed (and disables
  // check-out) even before the night audit runs. The check-out actions post
  // these for real before judging the balance server-side.
  let pendingStayCharges: PendingStayChargeLine[] = [];

  if (isCheckoutAllowed) {
    try {
      pendingStayCharges = buildPendingStayChargeLines({
        reservationId: folio.reservation.id,
        reservationNo: folio.reservation.reservationNo,
        arrivalDate: folio.reservation.arrivalDate,
        departureDate: folio.reservation.departureDate,
        reservationNights: folio.reservation.reservationNights,
        lineItems: folio.lineItems,
        articles: stayChargeArticles,
      });
    } catch (error) {
      if (error instanceof StayChargePostingError) {
        return (
          <ErrorState
            message={
              checkoutStayChargeFailure(error, {
                action: "CheckOutPage",
                stage: "stay-charge-projection",
              }).error
            }
          />
        );
      }

      throw error;
    }
  }

  const totals = computeFolioTotals(
    [...folio.lineItems, ...pendingStayCharges] as Parameters<
      typeof computeFolioTotals
    >[0],
    folio.payments,
    settings,
  );
  const balanceState = folioBalanceState(totals.balance);
  const hasBalanceDue = balanceState === "due";
  const reservationTagihanUrl = `/app/fo/reservasi/${folio.reservation.id}?tab=tagihan`;

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-5 lg:p-6 [&_button]:min-h-11 [&_a]:min-h-11 [&_input:not([type=checkbox]):not([type=hidden])]:min-h-11">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Check-out</h1>
          <p className="mt-1 break-words text-sm text-slate-600">
            <span className="font-medium text-slate-900">{folio.reservation.guest.fullName}</span>
            {" · "}{folio.reservation.room ? `Room ${folio.reservation.room.number}` : "Room not assigned"}
            {" · "}{folio.reservation.reservationNo}
          </p>
        </div>
        <Link
          href={reservationTagihanUrl}
          className={buttonVariants({ variant: "outline" })}
        >
          Back to Charges
        </Link>
      </header>

      <div className="grid items-start gap-4 desktop:lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <StepCard title="1. Verify Zero Balance Due">
            <div className="p-4 text-sm sm:p-5">
              <div className="grid overflow-hidden border border-slate-200 rounded-lg sm:grid-cols-2">
                <MetricBox
                  label="Total Charges"
                  value={formatIDR(totals.totalCharges)}
                />
                <MetricBox
                  label="Total Payments"
                  value={formatIDR(totals.totalPaid)}
                />
              </div>
              <ZeroBalanceNotice balance={totals.balance} />
            </div>
          </StepCard>

          {!isClosed && isCheckoutAllowed && hasBalanceDue ? (
            <StepCard
              title="2. Final Payment"
              meta={checkoutBalanceHeading(totals.balance)}
            >
              <FinalPaymentForm
                folioId={folio.id}
                reservationId={folio.reservation.id}
                balance={totals.balance}
              />
            </StepCard>
          ) : (
            <StepCard title="2. Final Payment">
              <div className="p-4 text-sm text-slate-500">
                {balanceState === "credit"
                  ? `No final payment is required. Refund the credit of ${absoluteBalanceLabel(
                      totals.balance,
                    )} to the guest.`
                  : "No final payment is required."}
              </div>
            </StepCard>
          )}

        </div>

        <div className="min-w-0 space-y-3 desktop:lg:sticky desktop:lg:top-5 [&_label]:min-h-11">
          <StepCard title="3. Complete Check-out">
            {isClosed ? (
              <div className="space-y-3 p-4 sm:p-5">
                <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-semibold">Check-out completed</p>
                    <p className="mt-1 text-xs text-emerald-600">
                      Check-out time:{" "}
                      {folio.closedAt ? dateTimeLabel(folio.closedAt) : "-"}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <a
                                      href={`/api/folios/${folio.id}/bill`}
                                      download
                                      className={buttonVariants({ variant: "default", className: "h-auto min-h-11 min-w-0 max-w-full whitespace-normal break-words py-2 text-center desktop:h-auto" })}
                                    >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download Bill
                  </a>
                  <Link
                                      href="/app/fo/reservasi/kalender"
                                      className={buttonVariants({ variant: "outline", className: "h-auto min-h-11 min-w-0 max-w-full whitespace-normal break-words py-2 text-center desktop:h-auto" })}
                                    >
                    <Undo2 className="h-4 w-4" aria-hidden="true" />
                    Back to Reservation Calendar
                  </Link>
                </div>
              </div>
            ) : isCheckoutAllowed && !hasBalanceDue ? (
              <CompleteCheckoutForm
                folioId={folio.id}
                reservationId={folio.reservation.id}
                balance={totals.balance}
              />
            ) : (
              <div className="p-4 text-sm text-red-600">
                This folio is not ready for check-out.
              </div>
            )}
          </StepCard>
          <div id="checkout-pinned-action-footer" className="[&>div]:static" />
        </div>

        <aside className="min-w-0 desktop:lg:col-span-2">
          <PreviewBill
            folio={folio}
            settings={settings}
            totals={totals}
            pendingLines={pendingStayCharges}
          />
        </aside>
      </div>

    </main>
  );
}
