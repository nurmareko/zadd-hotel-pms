import { ArrangementType } from "@prisma/client";
import { ArrowRight, BedDouble } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/ui/empty-state";
import { formatIDR } from "@/lib/format";
import type { NightAuditPlan } from "@/lib/night-audit";

import { NightAuditBlockerList } from "./blocker-list";

type PreRunSummaryProps = {
  plan: NightAuditPlan;
};

function ArrangementBadge({
  arrangement,
  count,
}: {
  arrangement: ArrangementType;
  count: number;
}) {
  return (
    <div className="border border-blue-100 bg-blue-50/50 rounded-lg p-4">
      <div className="text-[10px] font-semibold uppercase tracking-[0.10em] text-blue-600">
        {arrangement}
      </div>
      <div className="num mt-2 text-[28px] font-bold leading-none text-blue-900">
        {count}
      </div>
      <div className="mt-1.5 text-xs font-medium text-blue-700/80">
        in-house reservations
      </div>
    </div>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border py-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="num font-semibold text-foreground">{value}</span>
    </div>
  );
}

export function PreRunSummary({ plan }: PreRunSummaryProps) {
  return (
    <div
      className="grid gap-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring desktop:lg:[@media(min-height:600px)]:max-h-[calc(100dvh-320px)] desktop:lg:[@media(min-height:600px)]:overflow-y-auto"
      role="region"
      aria-label="Pre-audit review"
      tabIndex={0}
    >
      {plan.warnings.length > 0 ? (
        <section className="border border-amber-200 bg-amber-50 rounded-lg p-4 text-sm text-amber-900">
          <div className="text-xs font-bold uppercase tracking-[0.08em] text-amber-800">
            Warnings
          </div>
          <div className="mt-2 space-y-1 leading-5">
            {plan.warnings.map((warning) => (
              <div key={warning}>{warning}</div>
            ))}
          </div>
          {plan.openFbOrderCount > 0 ? (
            <Link
              href="/app/fb"
              className="mt-2 inline-flex items-center gap-1 rounded-sm font-semibold underline underline-offset-4 hover:text-amber-950 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Open F&B
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </section>
      ) : null}

      {plan.blockingErrors.length > 0 ? (
        <section className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <div className="text-xs font-bold uppercase tracking-[0.08em] text-red-800">
            Night Audit cannot run yet
          </div>
          <p className="mt-1 leading-5">
            Resolve each reservation or configuration issue listed below, then reload Night Audit before running it.
          </p>
          <NightAuditBlockerList blockers={plan.blockingErrors} />
        </section>
      ) : null}

      <section className="border border-border bg-card rounded-lg">
        <div className="border-b border-border px-5 py-4 text-base font-semibold tracking-tight text-foreground rounded-t-lg">
          {"PRE-AUDIT SUMMARY"}
        </div>
        <div className="grid gap-3 p-3.5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <ArrangementBadge
                arrangement={ArrangementType.RO}
                count={plan.arrangementBreakdown.RO}
              />
              <ArrangementBadge
                arrangement={ArrangementType.BB}
                count={plan.arrangementBreakdown.BB}
              />
              <ArrangementBadge
                arrangement={ArrangementType.HB}
                count={plan.arrangementBreakdown.HB}
              />
              <ArrangementBadge
                arrangement={ArrangementType.FB}
                count={plan.arrangementBreakdown.FB}
              />
            </div>

            <div
              className="mt-3 max-h-[340px] overflow-x-auto overflow-y-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              role="region"
              aria-label="In-house reservations"
              tabIndex={0}
            >
              <table className="w-full min-w-[760px] border-collapse text-sm">
                <thead>
                  <tr>
                    <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Reservation
                    </th>
                    <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Guest
                    </th>
                    <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Room
                    </th>
                    <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Current Arrangement
                    </th>
                    <th className="bg-background border-b border-border px-4 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Lines
                    </th>
                    <th className="bg-background border-b border-border px-4 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Total Posted
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {plan.reservations.length === 0 ? (
                    <tr>
                      <td className="px-3 py-3" colSpan={6}>
                        <EmptyState
                          icon={BedDouble}
                          title="No in-house guests"
                          description="No checked-in reservations for this business date."
                        />
                      </td>
                    </tr>
                  ) : (
                    plan.reservations.map((reservation) => (
                      <tr
                        className="border-b border-border/60 last:border-b-0 odd:bg-white even:bg-slate-50 hover:bg-accent/50"
                        key={reservation.id}
                      >
                        <td className="num px-4 py-3 font-semibold text-foreground">
                          {reservation.reservationNo}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {reservation.guestName}
                        </td>
                        <td className="num px-4 py-3 text-muted-foreground">
                          {reservation.roomNumber}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {reservation.arrangementType}
                        </td>
                        <td className="num px-4 py-3 text-right text-muted-foreground">
                          {reservation.lineItemCount}
                        </td>
                        <td className="num px-4 py-3 text-right font-semibold text-foreground">
                          {formatIDR(reservation.postingTotal)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <aside className="border border-border rounded-lg bg-slate-50 p-4 text-sm">
            <div className="mb-3 text-xs font-bold uppercase tracking-[0.08em] text-foreground">
              Operational summary
            </div>
            <MetricRow
              label="In-house reservations"
              value={String(plan.inHouseCount)}
            />
            <MetricRow label="Charge lines" value={String(plan.lineItemCount)} />
            <MetricRow
              label="Room Revenue"
              value={formatIDR(plan.roomRevenue)}
            />
            <MetricRow
              label="F&B Arrangement"
              value={formatIDR(plan.fbInclusionRevenue)}
            />
            <MetricRow
              label="Completed F&B orders"
              value={formatIDR(plan.closedFbRevenue)}
            />
            <MetricRow
              label="Other folio revenue"
              value={formatIDR(plan.otherRevenue)}
            />
            <div className="flex items-center justify-between gap-3 pt-2 text-[13px] font-bold uppercase tracking-[0.04em]">
              <span>Total Revenue</span>
              <span className="num">{formatIDR(plan.totalRevenue)}</span>
            </div>
          </aside>
        </div>
      </section>

      <section className="border border-border bg-card rounded-lg">
        <div className="border-b border-border px-5 py-4 text-base font-semibold tracking-tight text-foreground rounded-t-lg">
          {"ARTICLES TO BE POSTED"}
        </div>
        <div
          className="m-3.5 max-h-[340px] overflow-x-auto overflow-y-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          role="region"
          aria-label="Articles to be posted"
          tabIndex={0}
        >
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr>
                <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Code
                </th>
                <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Article
                </th>
                <th className="bg-background border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Amount Source
                </th>
                <th className="bg-background border-b border-border px-4 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Article Price
                </th>
              </tr>
            </thead>
            <tbody>
              {plan.postingArticles.map((article) => (
                <tr
                  className="border-b border-border/60 odd:bg-white even:bg-slate-50"
                  key={article.code}
                >
                  <td className="num px-4 py-3 font-semibold text-foreground">
                    {article.code}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {article.name}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {article.amountSource === "room-rate-snapshot"
                      ? "Package rate less Arrangement allocation"
                      : "Nightly Arrangement data"}
                  </td>
                  <td className="num px-4 py-3 text-right text-muted-foreground">
                    {article.amount ? formatIDR(article.amount) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
