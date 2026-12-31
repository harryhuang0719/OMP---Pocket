import { homedir } from "node:os";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  COLLAB_PROTO,
  encodeBase64Url,
  packEnvelope,
  unpackEnvelope,
  parseCollabLink,
  type GuestFrame,
  type HostFrame,
} from "@oh-my-pi/pi-wire";
import { trackProcess } from "./resources.ts";
import { bindProject } from "./deliveries.ts";
import { Fault, Session, NAME, requireThat, type Mode } from "./session.ts";
import { HOST, type HostOS } from "./platform.ts";

/** Read the registry on the host only. Never accept a PID or a link from the phone. */
export type Client = { binary: string; cwd: string; env: Record<string, string | undefined> };
export type Host = {
  pid: number;
  instanceId: string;
  sessionId: string;
  generation: number;
  access: Mode;
  relayConnected: boolean;
  busy?: boolean;
  inputRequired?: boolean;
  inputKind?: string | null;
  participants?: number;
  startedAt?: number | string;
  cwd?: string;
  sessionName?: string;
};
// Linux only: appended when present (snap, Linuxbrew and the sbin that Ubuntu adds for users).
export const LINUX_EXTRA_PATH = ["/usr/local/sbin", "/snap/bin", "/home/linuxbrew/.linuxbrew/bin"] as const;
function isDirectory(dir: string) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
// A login item runs with a smaller PATH than Terminal. Preserve the selected
// OMP and shell search order, and fill in missing per-user command directories.
// Never evaluate shell startup files or import credentials from another process.
export function nativePath(
  home: string,
  current: string | undefined,
  { os = HOST, exists = isDirectory }: { os?: HostOS; exists?: (dir: string) => boolean } = {},
) {
  const dirs = (current || "").split(delimiter).filter((p) => isAbsolute(p));
  return [
    ...new Set([
      ...dirs,
      join(home, ".local/bin"),
      join(home, ".bun/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
      ...(os === "darwin" ? [] : LINUX_EXTRA_PATH.filter((dir) => exists(dir))),
    ]),
  ].join(delimiter);
}
export const localClient = (): Client => {
  const home = homedir();
  const env = { ...process.env, HOME: home, PATH: nativePath(home, process.env.PATH) };
  const binary = Bun.which("omp", { PATH: env.PATH });
  if (!binary) throw new Fault(503, "omp");
  return { binary, env, cwd: process.cwd() };
};
function cli(client: Client, args: string[]) {
  const p = Bun.spawnSync([client.binary, "collab", ...args, "--json"], {
    cwd: client.cwd,
    env: client.env,
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
    timeout: 5500,
  });
  try {
    requireThat(p.exitCode === 0, 503, "registry");
    return JSON.parse(p.stdout.toString());
  } catch {
    throw new Fault(503, "registry");
  }
}
// What a program printed, once it has ended well. After `ms`, or when `signal` says so, whoever asks gets
// an error instead and can ask again. A program that has not ended by then is killed, for it may not listen
// when it is told to. One that has ended and left its output to another program is not waited for either.
export async function printed(
  command: string[],
  ms: number,
  signal: AbortSignal,
  where: Partial<Pick<Client, "cwd" | "env">> = {},
) {
  signal.throwIfAborted();
  const p = Bun.spawn(command, {
    ...where,
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
    timeout: ms,
    killSignal: "SIGKILL",
    signal,
  });
  const output = p.stdout.getReader(),
    parts: Uint8Array[] = [];
  const read = async () => {
    for (let one; !(one = await output.read()).done; ) parts.push(one.value);
  };
  const ended = async () => {
    if ((await p.exited) !== 0) throw new Error();
  };
  let give = () => {};
  const late = new Promise<never>((_, no) => (give = () => no(new Error())));
  // When Pocket itself was held up the time is over, and the answer has come and was not read yet.
  let timer = setTimeout(() => (timer = setTimeout(give, 200)), ms);
  signal.addEventListener("abort", give);
  try {
    await Promise.race([Promise.all([ended(), read()]), late]);
    signal.throwIfAborted();
    return Buffer.concat(parts).toString();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", give);
    // Or this end of it stays open as long as that other program runs.
    void output.cancel().catch(() => {});
  }
}
// Automatic discovery must leave the relay responsive while OMP is starting.
// No raw subprocess output (which can contain a room link) goes into errors.
async function shareCli(client: Client, args: string[], signal: AbortSignal) {
  try {
    const { cwd, env } = client;
    return JSON.parse(
      await printed([client.binary, "collab", ...args, "--json"], 5500, signal, { cwd, env }),
    );
  } catch {
    throw new Fault(503, args[0] === "link" ? "link" : "registry");
  }
}
function listing(data: { version?: number; hosts?: Host[] }) {
  requireThat(data?.version === 1 && Array.isArray(data.hosts), 502, "version");
  return (data.hosts as Host[]).filter(
    (h) =>
      h?.relayConnected === true &&
      Number.isSafeInteger(h.pid) &&
      h.pid > 0 &&
      typeof h.instanceId === "string" &&
      typeof h.sessionId === "string" &&
      /^[A-Za-z0-9_-]{6,100}$/.test(h.instanceId) &&
      Number.isSafeInteger(h.generation),
  );
}
export function hosts(client: Client) {
  return listing(cli(client, ["list"]));
}
export async function sharedHosts(client: Client, signal: AbortSignal) {
  return listing(await shareCli(client, ["list"], signal));
}
const same = (a: Host, b: Host) =>
  a.instanceId === b.instanceId &&
  a.generation === b.generation &&
  a.sessionId === b.sessionId &&
  a.pid === b.pid;
export function selectHost(client: Client, pid: number) {
  const found = hosts(client).filter((h) => h.pid === pid);
  requireThat(found.length === 1, 409, "pid");
  return found[0];
}

// Wire-compatible, local-only guest. This is never sent to the phone.
function seal(key: Uint8Array, frame: GuestFrame, peer: number) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    iv,
    cipher.update(JSON.stringify(frame), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return packEnvelope(peer, body);
}
function open(key: Uint8Array, bytes: Uint8Array, peer: number): HostFrame {
  const env = unpackEnvelope(bytes);
  if (!env || (env.peerId !== 0 && env.peerId !== peer) || env.payload.length < 29)
    throw new Error("envelope");
  const msg = env.payload;
  const decipher = createDecipheriv("aes-256-gcm", key, msg.subarray(0, 12));
  decipher.setAuthTag(msg.subarray(-16));
  const raw = Buffer.concat([decipher.update(msg.subarray(12, -16)), decipher.final()]);
  return JSON.parse(raw.toString()) as HostFrame;
}

type SocketData = { room: string; peer?: number; key?: Uint8Array; session?: Session };
type Link = Bun.ServerWebSocket<SocketData>;

export function makeBridge(onChange: () => void = () => {}, port = 0) {
  const sockets = new Map<string, Link>();
  const listeners = new Set<() => void>();
  const retrying = new WeakSet<Session>();
  const socketChanged = () => {
    for (const fn of listeners) fn();
  };
  const sessions = new Map<string, Session>();
  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port,
    fetch(request, server) {
      const u = new URL(request.url);
      const m = /^\/r\/([a-zA-Z0-9_-]{10,64})$/.exec(u.pathname);
      // This endpoint can ONLY be an OMP host, never a browser or guest.
      if (
        m &&
        request.method === "GET" &&
        !request.headers.has("origin") &&
        request.headers.get("host") === "127.0.0.1:" + server.port &&
        u.search === "?role=host" &&
        sockets.size < 12 &&
        server.upgrade(request, { data: { room: m[1] } })
      )
        return;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 8 * 1024 * 1024,
      idleTimeout: 90,
      open(ws) {
        if (sockets.has(ws.data.room)) return ws.close(4009, "duplicate");
        sockets.set(ws.data.room, ws);
        socketChanged();
      },
      message(ws, msg) {
        const { session, key } = ws.data;
        if (!key || !session) return;
        try {
          if (typeof msg === "string") throw new Error("invalid");
          session.receive(open(key, msg, ws.data.peer!));
        } catch {
          session.close();
        }
      },
      close(ws) {
        if (sockets.get(ws.data.room) !== ws) return;
        sockets.delete(ws.data.room);
        ws.data.session?.hungUp();
        socketChanged();
      },
    },
  });
  const relay = "ws://127.0.0.1:" + server.port;
  type Selected = { macKey: string; project: string; windowId?: string };
  function checkGrant(host: Host, access: Mode, alias: string) {
    requireThat(/^[\p{L}\p{N} _·().-]{1,36}$/u.test(alias) && alias.trim() === alias, 400, "alias");
    requireThat(![...sessions.values()].some((s) => s.alias === alias), 409, "alias");
    requireThat(access === "view" || (access === "control" && host.access === "control"), 403, "view");
  }
  const linkArgs = (host: Host, access: Mode) => [
    "link",
    host.instanceId,
    ...(access === "view" ? ["--view"] : []),
  ];
  function grant(client: Client, host: Host, access: Mode, alias: string, lab = false, selected?: Selected) {
    checkGrant(host, access, alias);
    requireThat(same(host, selectHost(client, host.pid)), 409, "stale");
    return joinRoom(cli(client, linkArgs(host, access)), host, access, alias, lab, selected);
  }
  async function grantShared(
    client: Client,
    host: Host,
    alias: string,
    signal: AbortSignal,
    owns: () => Promise<boolean>,
  ) {
    const access = host.access;
    checkGrant(host, access, alias);
    const matches = (await sharedHosts(client, signal)).filter((item) => item.pid === host.pid);
    requireThat(matches.length === 1 && same(host, matches[0]) && access === matches[0].access, 409, "stale");
    requireThat((await owns()) && !signal.aborted, 409, "stale");
    const link = await shareCli(client, linkArgs(host, access), signal);
    requireThat((await owns()) && !signal.aborted, 409, "stale");
    checkGrant(host, access, alias);
    return joinRoom(link, host, access, alias, false);
  }
  function joinRoom(
    link: { version: number; access: Mode; instanceId: string; generation: number; url: string },
    host: Host,
    access: Mode,
    alias: string,
    lab: boolean,
    selected?: Selected,
  ) {
    requireThat(
      link?.version === 1 &&
        link.access === access &&
        link.instanceId === host.instanceId &&
        link.generation === host.generation &&
        typeof link.url === "string",
      409,
      "stale",
    );
    const parsed = parseCollabLink(link.url);
    requireThat(
      !("error" in parsed) &&
        parsed.wsUrl === relay + "/r/" + parsed.roomId &&
        !!parsed.writeToken === (access === "control"),
      409,
      "relay",
    );
    const ws = sockets.get(parsed.roomId);
    requireThat(ws && !ws.data.session && ws.readyState === 1, 409, "room");
    // OMP treats peer IDs as a room-local sequence. Never recycle a prior
    // guest ID when closing and reopening a phone tab on the same host.
    const peer = (ws.data.peer ?? 0) + 1;
    ws.data.peer = peer;
    const key = Uint8Array.from(parsed.key);
    const dispatch = (frame: GuestFrame) => {
      if (ws.readyState !== 1 || ws.sendBinary(seal(key, frame, peer)) === 0)
        throw new Fault(503, "disconnected");
    };
    const session = new Session(
      alias,
      access,
      host.sessionId,
      dispatch,
      onChange,
      () => {
        sessions.delete(session.id);
        key.fill(0);
        ws.data.key = undefined;
        ws.data.session = undefined;
        if (ws.readyState === 1) {
          ws.sendText(JSON.stringify({ t: "peer-left", peer }));
          // A catalog selection closes only the phone guest. The original
          // Mac window remains open; reconnecting requires another selection.
          if (!selected && !retrying.has(session)) ws.close(4001, "local grant ended");
        }
      },
      lab,
      selected,
    );
    trackProcess(session, host.pid, host.startedAt);
    bindProject(session, host.cwd);
    ws.data.key = key;
    ws.data.session = session;
    sessions.set(session.id, session);
    try {
      ws.sendText(JSON.stringify({ t: "peer-joined", peer }));
      dispatch({
        t: "hello",
        proto: COLLAB_PROTO,
        name: NAME,
        ...(parsed.writeToken ? { writeToken: encodeBase64Url(parsed.writeToken) } : {}),
      });
    } catch {
      session.close();
      throw new Fault(503, "disconnected");
    } finally {
      parsed.key.fill(0);
      parsed.writeToken?.fill(0);
    }
    return session;
  }
  function sweep() {
    for (const s of sessions.values()) {
      if (!s.live && Date.now() - s.started > 30000) s.close();
      s.expire();
    }
  }
  const timer = setInterval(() => {
    sweep();
    // It counts seconds. An open phone page asks for a snapshot several times a second, so not in sweep.
    for (const s of sessions.values()) s.tick();
  }, 1000);
  timer.unref();
  return {
    relay,
    grant,
    grantShared,
    // Only a guest that never received its first welcome can be retried on the same socket.
    // The next attempt must repeat owner, registry and relay validation and use a new peer ID.
    retryWelcome(session: Session) {
      if (!session.awaitingWelcome || sessions.get(session.id) !== session) return false;
      retrying.add(session);
      session.close();
      return true;
    },
    watchHosts(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sessions,
    change: onChange,
    pending: () => [...sockets.values()].filter((ws) => !ws.data.session).length,
    snapshot(who?: string) {
      sweep();
      return [...sessions.values()].filter((s) => s.live).map((s) => s.snapshot(who));
    },
    revoke() {
      for (const s of [...sessions.values()]) s.close();
    },
    close() {
      clearInterval(timer);
      listeners.clear();
      this.revoke();
      server.stop(true);
    },
  };
}
export type Bridge = ReturnType<typeof makeBridge>;
