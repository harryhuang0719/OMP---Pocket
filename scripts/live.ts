import { gateway } from "./gateway.ts";
import { restoreIdleView } from "./upgrade-view.ts";
import { openSessions } from "./open-sessions.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, lstatSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createService } from "../src/service.ts";
import { accessSite, authorize, type Identity, type Site } from "../src/access.ts";
import { connector, takeSupervised } from "./connector.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { localClient } from "../src/collab.ts";
import { UsageProvider } from "../src/usage-provider.ts";
import { localSpeech } from "../src/speech-engine.ts";
import { privateFolder } from "../src/workspace.ts";
import { clearStaging } from "../src/staging.ts";
import { controlSocket } from "../src/console.ts";
import { pilotRoom } from "./pilot.ts";

async function start() {
  process.umask(0o077);
  const supervised = takeSupervised();
  const home = homedir();
  const root = realpathSync(process.cwd());
  if (root !== join(home, ".config/omp-pocket")) throw Error("unexpected configuration directory");
  privateFolder(root);
  // Match the CLI's guard against sharing a data store with another installation.
  // Inspect names only. No settings from a second profile are read.
  const configHome = join(home, ".config");
  for (const dir of readdirSync(configHome, { withFileTypes: true })) {
    if (dir.name === "omp-pocket" || !dir.isDirectory()) continue;
    if (lstatSync(join(configHome, dir.name, "omp-pocket"), { throwIfNoEntry: false }))
      throw Error("existing installation");
  }
  const config = join(root, "settings.json");
  const st = lstatSync(config);
  if (!st.isFile() || st.nlink !== 1 || st.mode & 0o077 || st.uid !== process.getuid?.())
    throw Error("configuration permissions");
  const settings = (await Bun.file(config).json()) as {
    identity: Identity;
    site: Site;
    discoverMac: boolean;
    network?: string;
    relayPort?: number;
  };
  const site = settings.site;
  const localGateway = settings.network === "private" ? gateway(root, site.host) : undefined;
  const host = localGateway ? site.host : accessSite(site).host;
  const allow = localGateway?.allow ?? authorize(settings.identity, undefined, site);
  const port = settings.relayPort ?? 17864;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof settings.discoverMac !== "boolean")
    throw Error("invalid settings");
  const tunnel = localGateway ?? connector(root, { supervised });
  const work = privateFolder(join(home, "Workspaces", "OMP-Pocket"));
  const data = privateFolder(join(home, ".local/share/omp-pocket"));
  // A host-only opt-in, never inferred from a phone request or the hostname.
  const nativeNew = () => {
    try {
      const marker = lstatSync(join(root, "native-new.enabled"), { throwIfNoEntry: false });
      return (
        !!marker &&
        marker.isFile() &&
        marker.size === 0 &&
        marker.nlink === 1 &&
        marker.uid === process.getuid?.() &&
        !(marker.mode & 0o077)
      );
    } catch {
      return false;
    }
  };
  const socket = join(root, "pocket.sock"),
    owner = join(root, "control.sock");
  if (existsSync(socket) || existsSync(owner)) throw Error("endpoint in use");
  const devices = new Devices(root),
    lab = pilotRoom();
  const stats = { authorized: 0, challenge: 0, paired: 0, left: 0, command: 0, denied: 0 };
  const mac = localClient();
  const app = await createService({
    trial: {
      socket,
      host,
      allow,
      ensureRoom: async () => {
        throw Error("no automatic grants");
      },
      audit(kind) {
        stats[kind]++;
      },
      terminal: {
        devices,
        port,
        accounts: new UsageProvider(mac),
        speech: localSpeech(),
        open: (b) =>
          new Desk(b, {
            work,
            data,
            picker: { home, agent: join(home, ".omp/agent") },
            mac,
            operatorRoot: root,
            discoverMac: settings.discoverMac,
            nativeNew,
            codex: { config: root },
            lab: {
              async start(bridge) {
                await lab.ensureRoom(bridge);
                return lab.session!;
              },
              proof: lab.proof,
              end: lab.close,
              reset: lab.retire,
              pid: () => lab.fixture?.child.pid,
            },
          }),
      },
    },
  });
  try {
    await restoreIdleView(root, app.desk!);
  } catch {
    console.error("View recovery skipped; saved OMP records remain available.");
  }
  const open = openSessions(root, app.desk!, {
    interrupted: app.interrupted,
  });
  app.desk!.awaited = open.awaited;
  let closing = false;
  const local = controlSocket(
    owner,
    app,
    devices,
    () => stats,
    {
      status: tunnel.status,
      start: tunnel.start,
      stop: () => void stop(),
    },
    app.desk!.waits,
  );
  async function stop() {
    if (closing) return;
    closing = true;
    // Let an owner-initiated shutdown response flush, then close both endpoints.
    local.stop(false);
    open.stop();
    const speechStopped = app.drain();
    await Promise.all([app.desk?.shutdown(), tunnel.stop()]);
    await speechStopped;
    app.close();
    for (const f of [socket, owner]) if (existsSync(f) && lstatSync(f).isSocket()) unlinkSync(f);
    process.exit(0);
  }
  process.on("SIGHUP", () => {
    if (!closing)
      void app.refreshUI().then(
        () => console.log("UI assets reloaded."),
        () => console.error("UI assets unchanged."),
      );
  });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  writeFileSync(
    join(root, "daily.pid.json"),
    JSON.stringify({ pid: process.pid, started: new Date().toISOString() }),
    { mode: 0o600 },
  );
  tunnel?.start();
  clearStaging();
  setInterval(() => clearStaging(), 10 * 60_000).unref();
  console.log("OMP Pocket live ready.");
}
// Fixed words only: never paths, settings values or tokens.
const REFUSALS = [
  "unexpected configuration directory",
  "existing installation",
  "configuration permissions",
  "endpoint in use",
];
if (import.meta.main)
  start().catch((err) => {
    console.error("Live start refused.");
    if (err instanceof Error && REFUSALS.includes(err.message)) console.error("Reason: " + err.message);
    process.exit(1);
  });
