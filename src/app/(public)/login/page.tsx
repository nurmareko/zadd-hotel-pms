import Image from "next/image";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { getRoleHome } from "@/lib/role-routes";
import { loginLogos, resolveLoginBrand } from "@/lib/login-brand";

import { LoginForm } from "./login-form";

export default async function LoginPage() {
  const session = await auth();

  if (session?.user) {
    redirect(getRoleHome(session.user.role));
  }

  const brand = resolveLoginBrand(process.env.LOGIN_BRAND, process.env.VERCEL_PROJECT_ID);
  const logo = brand === "pms" ? null : loginLogos[brand];

  return (
    <main className="relative isolate flex min-h-screen items-center justify-center overflow-hidden bg-emerald-950 p-4 font-jakarta text-slate-900 sm:p-8">
      <Image
        src="/images/login-streamside.jpg"
        alt=""
        aria-hidden="true"
        fill
        priority
        sizes="100vw"
        className="-z-20 object-cover object-center"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-emerald-950/30"
      />

      <div className="relative z-10 flex w-full max-w-[1000px] flex-col overflow-hidden rounded-lg border border-stone-100/60 bg-stone-50/95 shadow-[0_16px_40px_rgba(20,45,34,0.32)] md:min-h-[600px] md:flex-row">
        <section className="hidden w-[45%] flex-col justify-between border-r border-emerald-100/15 bg-emerald-950/70 px-10 py-12 text-white backdrop-blur-[2px] md:flex lg:px-12">
          <div>
            <BrandBlock inverted />
          </div>

          {logo ? (
            <div className="my-10 flex items-center justify-center rounded-lg border border-white/80 bg-white px-5 py-4 shadow-[0_8px_24px_rgba(0,0,0,0.2)]">
              <Image
                {...logo}
                alt={logo.alt}
                priority
                className="h-auto max-h-[290px] w-full max-w-[290px] object-contain"
              />
            </div>
          ) : (
            <div className="mt-16 max-w-md">
              <h1 className="text-[32px] font-bold leading-tight text-white">
                Hotel Management
              </h1>
              <p className="mt-4 text-[15px] leading-relaxed text-white/80">
                A modern operations workspace designed for hospitality training
                and professionals. Supporting Front Office, Housekeeping,
                Food &amp; Beverage, Accounting, and General Manager teams.
              </p>
            </div>
          )}

          {brand === "partel" ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-white/80 bg-white px-3 py-2.5 shadow-sm">
            <Image
              src="/images/logo-fit-telkom.png"
              alt="Fakultas Ilmu Terapan Telkom University"
              width={837}
              height={159}
              priority
              className="h-8 w-auto max-w-[58%] object-contain"
            />
            <Image
              src="/images/logo-dho-telkom.png"
              alt="Diploma of Hotel Operations Telkom University"
              width={935}
              height={939}
              priority
              className="h-11 w-11 shrink-0 object-contain"
            />
            <Image
              src="/images/logo-cube.png"
              alt="Partner Logo"
              width={838}
              height={965}
              priority
              className="h-11 w-auto shrink-0 object-contain"
            />
          </div>
          ) : (
            <div className="flex items-center justify-between border-t border-white/20 pt-6 text-[12px] font-medium text-white/75">
              <span>Secure Access</span>
              <span>Role-Based Workspace</span>
            </div>
          )}
        </section>

        <section className="flex flex-1 items-center justify-center bg-stone-50/95 px-6 py-10 sm:px-10 sm:py-16">
          <div className="w-full max-w-[380px]">
            <div className="mb-8 md:hidden">
              <BrandBlock compact />
              {logo && (
                <div className="mt-6 flex justify-center rounded-lg bg-white p-4">
                  <Image
                    {...logo}
                    alt={logo.alt}
                    priority
                    className="h-auto max-h-32 w-auto max-w-full object-contain"
                  />
                </div>
              )}
            </div>

            <div className="mb-8 text-center">
              <h2 className="text-[28px] font-bold text-emerald-950">
                Welcome
              </h2>
              <p className="mt-2 text-[15px] text-emerald-950/65">
                Sign in to your account to continue
              </p>
            </div>

            <LoginForm />
          </div>
        </section>
      </div>
    </main>
  );
}

function BrandBlock({
  compact = false,
  inverted = false,
}: {
  compact?: boolean;
  inverted?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <div
        className={
          inverted
            ? "flex shrink-0 items-center justify-center rounded-lg border border-white/80 bg-white text-emerald-950 shadow-[0_4px_12px_rgba(0,0,0,0.22)]"
            : "flex shrink-0 items-center justify-center rounded-lg border border-emerald-900/15 bg-emerald-950 text-white shadow-sm"
        }
        style={{
          width: compact ? 40 : 48,
          height: compact ? 40 : 48,
          fontSize: compact ? 19 : 23,
          fontWeight: 700,
        }}
      >
        Z
      </div>
      <div>
        <div
          className={
            inverted
              ? "text-[13px] font-semibold tracking-[0.12em] text-white"
              : "text-[13px] font-semibold tracking-[0.12em] text-emerald-800"
          }
        >
          ZADD
        </div>
        <div
          className={
            inverted
              ? "text-[16px] font-semibold leading-tight text-white"
              : "text-[16px] font-bold leading-tight text-emerald-950"
          }
        >
          Hotel Management
        </div>
      </div>
    </div>
  );
}
