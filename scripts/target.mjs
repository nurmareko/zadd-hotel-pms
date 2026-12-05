import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const targets = ["pms", "telu", "partel"];
const environments = ["development", "preview", "production"];
const operations = ["env:pull", "db:status", "db:seed", "db:demo", "db:reset", "db:migrate", "deploy"];
export const usage = "npm run target -- <pms|telu|partel> <env:pull|db:status|db:seed|db:demo|db:reset|db:migrate|deploy> [development|preview|production]";

export class TargetError extends Error {}
const fail = (message) => { throw new TargetError(message); };

export function parseArgs(args) {
  const [target, operation, environment = "development"] = args;
  if (args.length < 2 || args.length > 3 || !targets.includes(target) || !operations.includes(operation) || !environments.includes(environment)) fail(usage);
  if (operation === "deploy" && (args.length !== 3 || environment === "development")) fail("Deploy requires explicit preview or production.");
  return { target, operation, environment };
}

export function validateProject(config, target) {
  const project = config[target];
  if (project?.projectName !== `zadd-hotel-${target}` || !/^prj_[A-Za-z0-9]+$/.test(project?.projectId ?? "") || !/^[A-Za-z0-9_]+$/.test(project?.orgId ?? "")) {
    fail(`Configure the real projectId and orgId for ${target} in targets.json; no project-name or local-link fallback is allowed.`);
  }
  for (const other of targets) {
    if (other !== target && config[other]?.projectId === project.projectId) fail("Target project IDs must be distinct.");
  }
  return project;
}

// Only OS execution essentials survive. No inherited DB, auth, Prisma, NODE_OPTIONS,
// Vercel project selection, or test database settings enter a child process.
export function cleanEnvironment(inherited) {
  return Object.fromEntries(["PATH", "HOME", "USERPROFILE", "SystemRoot", "TMPDIR", "TEMP", "TMP", "LANG"]
    .filter((key) => inherited[key] !== undefined).map((key) => [key, inherited[key]]));
}

export function databaseIdentity(raw) {
  try {
    const url = new URL(raw);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.password || url.pathname.length < 2 || url.hash || /[\r\n\0]/.test(raw)) throw new Error();
    // Only Neon has the documented -pooler hostname convention. Never normalize
    // arbitrary providers' hostnames or trust query-string host overrides.
    const allowed = new Set(["schema", "sslmode", "channel_binding", "pgbouncer", "connection_limit", "pool_timeout", "connect_timeout", "statement_cache_size", "sslaccept"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key)) || [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1)) throw new Error();
    return {
      host: url.hostname.endsWith(".neon.tech") ? url.hostname.replace(/-pooler(?=\.)/, "") : url.hostname,
      port: url.port || "5432",
      database: decodeURIComponent(url.pathname.slice(1)),
      schema: url.searchParams.get("schema") || "public",
    };
  } catch { fail("Invalid PostgreSQL URL or unsupported URL option; check the selected target file privately."); }
}

export function databaseEnvironment(values, project, environment, inherited = {}) {
  const pin = project.databases?.[environment];
  if (!pin || ![pin.host, pin.database, pin.schema].every((value) => typeof value === "string" && value.length)) fail("Configure this environment's database pin (host, database, schema, optional port) in targets.json.");
  const expected = { host: pin.host, port: pin.port || "5432", database: pin.database, schema: pin.schema };
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"]) {
    if (!values[key]?.trim()) fail(`Selected target file must define ${key}; inherited/root .env values are never a fallback.`);
    const actual = databaseIdentity(values[key]);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`${key} does not match the configured database pin.`);
  }
  const direct = new URL(values.DATABASE_URL_UNPOOLED);
  if (direct.hostname.endsWith(".neon.tech") && /-pooler\./.test(direct.hostname)) fail("DATABASE_URL_UNPOOLED must use the direct Neon endpoint.");
  return { ...cleanEnvironment(inherited), DATABASE_URL: values.DATABASE_URL, DATABASE_URL_UNPOOLED: values.DATABASE_URL_UNPOOLED, NODE_ENV: "production" };
}

export function validateDatabaseIsolation(config, target, environment) {
  const selected = config[target]?.databases?.[environment];
  if (!selected) fail("Configure this environment's database pin in targets.json before pulling or using credentials.");
  for (const other of targets) {
    for (const [stage, pin] of Object.entries(config[other]?.databases ?? {})) {
      if (!pin || (other === target && (stage === environment || target === "pms"))) continue;
      if (pin.host === selected.host && (pin.port || "5432") === (selected.port || "5432") && pin.database === selected.database) {
        fail("Database pins must be independent across targets and across protected target environments; only pms may share environments.");
      }
    }
  }
}

export function destinationLabel(raw) {
  // A fingerprint permits comparison without exposing usernames, passwords, URL
  // query parameters, or untrusted terminal control sequences in DB identifiers.
  return `database fingerprint ${createHash("sha256").update(JSON.stringify(databaseIdentity(raw))).digest("hex").slice(0, 16)}`;
}

export function confirmationPhrases({ target, operation, environment }) {
  if (operation === "env:pull" || operation === "db:status") return [];
  const phrases = [`${operation} ${target} ${environment}`];
  if (["db:seed", "db:demo", "db:reset"].includes(operation) && target !== "pms" && environment === "production") {
    phrases.push(`I ACCEPT DATA LOSS ON ${target} production`);
  }
  return phrases;
}

export async function confirm(selection, input = process.stdin, output = process.stdout) {
  const phrases = confirmationPhrases(selection);
  if (!phrases.length) return;
  if (!input.isTTY || !output.isTTY) fail("Writes require an interactive terminal and exact typed confirmation; no --yes bypass.");
  const readline = createInterface({ input, output });
  try {
    for (const phrase of phrases) {
      if (await readline.question(`Type "${phrase}" to continue: `) !== phrase) fail("Confirmation did not match; nothing executed.");
    }
  } finally { readline.close(); }
}

export function commandPlan(operation, workspace) {
  const prisma = join(root, "node_modules/prisma/build/index.js");
  const schema = join(workspace, "prisma/schema.prisma");
  const seed = (name) => [process.execPath, ["--import", "tsx", join(root, `prisma/${name}.ts`)]];
  switch (operation) {
    case "db:status": return [[process.execPath, [prisma, "migrate", "status", "--schema", schema]]];
    case "db:migrate": return [[process.execPath, [prisma, "migrate", "deploy", "--schema", schema]]];
    case "db:seed": return [seed("seed")];
    case "db:demo": return [seed("demo-seed")];
    case "db:reset": return [[process.execPath, [prisma, "migrate", "reset", "--force", "--skip-seed", "--skip-generate", "--schema", schema]], seed("seed"), seed("demo-seed")];
    default: fail("Unsupported database operation.");
  }
}

function run(command, args, cwd, env, timeout = 600_000) {
  // Seed scripts and upstream errors can print credentials/PII. Do not relay or
  // persist raw child output, even on failure. Never invoke a shell.
  const result = spawnSync(command, args, { cwd, env, stdio: "ignore", timeout });
  if (result.error || result.status !== 0) fail(`Child command failed (exit ${result.status ?? "unavailable"}); output withheld for safety. Check CLI installation, access, configuration, and migration state. Do not blindly retry writes; earlier steps may have committed.`);
}

const statusOutputLimit = 64 * 1024;
const statusFallback = "Migration status could not be classified. Privately verify the selected target configuration, CLI installation, and database access with the database administrator; share only a recognized Prisma error code, not raw output. Exit failure alone does not establish pending migrations.";

export function statusDiagnostic({ stdout = "", stderr = "", error, signal, truncated } = {}) {
  if (error || signal || truncated) return statusFallback;
  // Only recognized diagnostic lines become fixed messages. Never interpolate
  // URLs, identifiers, migration names, upstream advice, or exception text.
  const output = `${stdout}\n${stderr}`.replace(/\u001b\[[0-9;]*m/g, "");
  const codes = new Set([...output.matchAll(/^\s*(?:Error:\s*|Error code:\s*)(P\d{4})(?=\s|:|$)/gm)].map((match) => match[1]));
  for (const [code, message] of [
    ["P1000", "Database authentication failed. Privately verify the selected target credentials."],
    ["P1010", "Database access denied. Ask the database administrator to verify permissions."],
    ["P1001", "Prisma cannot reach the database server. Privately check endpoint availability and network access."],
    ["P1002", "The database connection timed out. Privately check server availability and network access."],
    ["P1011", "Prisma reported a TLS connection error. Privately verify the database TLS configuration."],
    ["P1017", "Prisma reported that the database connection closed. Privately check server and network availability."],
    ["P1003", "Prisma reported that the selected database does not exist. Privately verify the target configuration with the database administrator."],
  ]) {
    if (codes.has(code)) return message;
  }
  const messages = [];
  if (/^Your local migration history and the migrations table from your database are different:\s*$/m.test(output)) {
    messages.push("Prisma reports that local and database migration histories diverge. Have the database administrator reconcile the release history before any migration operation.");
  }
  if (codes.has("P3009") || /^Following migrations? have failed:\s*$/m.test(output)) {
    messages.push("Prisma reports failed migrations. Have the database administrator review migration recovery before any migration operation.");
  }
  if (/^The current database is not managed by Prisma Migrate\.\s*$/m.test(output)) {
    messages.push("Prisma migration history is not initialized. This does not establish that the database is empty; have the database administrator review whether baselining is required.");
  }
  if (/^Following migrations? have not yet been applied:\s*$/m.test(output)) {
    messages.push("Prisma reports pending migrations. Review the intended release and migration plan with the database administrator; this does not rule out other migration issues.");
  }
  return messages.length ? messages.join(" ") : statusFallback;
}

export async function runStatus(command, args, cwd, env) {
  const result = await new Promise((resolveResult) => {
    const chunks = { stdout: [], stderr: [] };
    let bytes = 0;
    let truncated = false;
    let error;
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => { error = true; child.kill(); }, 600_000);
    timer.unref();
    for (const stream of ["stdout", "stderr"]) {
      child[stream].on("data", (chunk) => {
        // Continue draining after the limit instead of killing the child and
        // replacing Prisma's actual exit code with a buffer-overflow failure.
        if (bytes + chunk.length > statusOutputLimit) truncated = true;
        const retained = chunk.subarray(0, Math.max(0, statusOutputLimit - bytes));
        if (retained.length) chunks[stream].push(Buffer.from(retained));
        bytes += retained.length;
      });
    }
    child.on("error", () => { error = true; });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolveResult({
        status, signal, error, truncated,
        stdout: Buffer.concat(chunks.stdout).toString("utf8"),
        stderr: Buffer.concat(chunks.stderr).toString("utf8"),
      });
    });
  });
  if (result.error || result.signal || result.status !== 0) {
    const error = new TargetError(`Read-only migration status check failed (exit ${result.status ?? "unavailable"}); raw output withheld for safety. ${statusDiagnostic(result)}`);
    error.exitCode = Number.isInteger(result.status) && result.status > 0 ? result.status : 1;
    throw error;
  }
}

function git(args) {
  const result = spawnSync("git", ["--no-pager", ...args], { cwd: root, env: cleanEnvironment(process.env), encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) fail("Unable to inspect tracked release files.");
  return result.stdout;
}

export function safeReleasePath(path) {
  return !path.split("/").some((part) => part.startsWith(".env") || [".vercel", ".git", ".targets", "node_modules"].includes(part)) && !/\.(pem|key)$/i.test(path);
}

export function copyReleaseFiles(workspace, paths, sourceRoot = root) {
  for (const path of paths) {
    if (!safeReleasePath(path)) fail("Tracked secret/local-state path found; release refused.");
    // Root skill packs are development tooling, not release inputs. Skip them
    // before lstat so their tracked symlinks are never followed or uploaded.
    if ([".agents", ".claude"].includes(path.split("/")[0])) continue;
    const source = join(sourceRoot, path);
    if (!lstatSync(source).isFile()) fail("Release files must be regular files (no symlinks or submodules).");
    const destination = join(workspace, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }
}

function copyRelease(workspace) {
  if (git(["status", "--porcelain", "--untracked-files=no"]).trim()) fail("Deploy requires a clean tracked working tree. Review and commit manually first; untracked files are not deployed.");
  copyReleaseFiles(workspace, git(["ls-files", "-z"]).split("\0").filter(Boolean));
}

export async function main(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) { console.log(usage); return; }
  const selection = parseArgs(args);
  const { target, operation, environment } = selection;
  const config = JSON.parse(readFileSync(join(root, "targets.json"), "utf8"));
  const project = validateProject(config, target);
  const envPath = join(root, ".targets", `${target}.${environment}.env`);
  console.log(`Target: ${target} | Project: ${project.projectName} | Environment: ${environment} | Operation: ${operation}`);
  let env = cleanEnvironment(process.env);
  if (operation !== "deploy") validateDatabaseIsolation(config, target, environment);
  if (operation.startsWith("db:")) {
    if (!existsSync(envPath) || !lstatSync(envPath).isFile()) fail("Selected target env file is missing or not a regular file. Run env:pull first.");
    env = databaseEnvironment(parseEnv(readFileSync(envPath, "utf8")), project, environment, process.env);
    console.log(destinationLabel(env.DATABASE_URL_UNPOOLED));
    if (operation === "db:seed") console.log("WARNING: overwrites hotel settings, roles, master data and demo-user passwords/activation.");
    if (operation === "db:demo") console.log("WARNING: replaces operational fixtures, payments, stock history, and ALL Night Audit rows. Not safe for live data.");
    if (operation === "db:reset") console.log("WARNING: drops the database schema, reapplies migrations, runs base seed AND destructive demo seed. All existing data is lost.");
  }
  if (operation === "deploy") console.log("Deploys tracked, clean source only. Remote project environment values are used, not local env files. A project's first deployment may be production even when preview is requested.");
  await confirm(selection);
  const workspace = mkdtempSync(join(tmpdir(), "zadd-target-"));
  try {
    if (operation === "env:pull" || operation === "deploy") {
      env = { ...env, VERCEL_ORG_ID: project.orgId, VERCEL_PROJECT_ID: project.projectId, CI: "1", NO_UPDATE_NOTIFIER: "1", VERCEL_TELEMETRY_DISABLED: "1" };
      if (operation === "env:pull") {
        const pulled = join(workspace, "pulled.env");
        run("vercel", ["env", "pull", pulled, "--environment", environment, "--yes"], workspace, env);
        // Validate before replacing the old file. Sensitive values unavailable
        // from Vercel must be supplied privately; placeholders fail URL validation.
        databaseEnvironment(parseEnv(readFileSync(pulled, "utf8")), project, environment);
        mkdirSync(dirname(envPath), { recursive: true, mode: 0o700 });
        const staging = mkdtempSync(join(dirname(envPath), ".pull-"));
        try {
          const staged = join(staging, "env");
          copyFileSync(pulled, staged);
          chmodSync(staged, 0o600);
          renameSync(staged, envPath);
        } finally { rmSync(staging, { recursive: true, force: true }); }
        console.log(`Replaced .targets/${target}.${environment}.env (private file; no stale local keys retained).`);
      } else {
        copyRelease(workspace);
        run("vercel", ["deploy", "--yes", ...(environment === "production" ? ["--prod"] : [])], workspace, env, 1_200_000);
        console.log("Deployment completed. Verify its environment, domains, and runtime in the selected project's Vercel dashboard.");
      }
    } else {
      mkdirSync(join(workspace, "prisma"));
      copyFileSync(join(root, "prisma/schema.prisma"), join(workspace, "prisma/schema.prisma"));
      cpSync(join(root, "prisma/migrations"), join(workspace, "prisma/migrations"), { recursive: true });
      for (const [command, commandArgs] of commandPlan(operation, workspace)) {
        // tsx needs the repository's path aliases; both DB URLs are explicitly
        // supplied, so Prisma's dotenv loading cannot override the destination.
        if (operation === "db:status") await runStatus(command, commandArgs, workspace, env);
        else run(command, commandArgs, operation === "db:seed" || operation === "db:demo" || commandArgs.includes("tsx") ? root : workspace, env);
      }
      console.log(operation === "db:status" ? "Migration status: up to date (read-only check)." : "Database operation completed.");
    }
  } finally { rmSync(workspace, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof TargetError ? error.message : "Target operation failed; details withheld to avoid exposing secrets. Check selected configuration and file permissions.");
    process.exitCode = error instanceof TargetError ? error.exitCode ?? 1 : 1;
  });
}
