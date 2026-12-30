// Shared by Bun and Safari. JWE is the message format, HTTPS is still required off loopback.
// Never accept a peer-selected algorithm or transmit an OMP capability.
import { validOrigin } from "./work-items.ts";
import type { VoiceRequest } from "./voice-types.ts";
import { CompactEncrypt, compactDecrypt, base64url } from "jose";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const secret = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
export async function importKey(key: string, usages: KeyUsage[] = ["encrypt", "decrypt"]) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(key)) throw new Error("key");
  const bytes = Uint8Array.from(base64url.decode(key));
  if (base64url.encode(bytes) !== key) throw new Error("key");
  try {
    return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, usages);
  } finally {
    bytes.fill(0);
  }
}
export async function box(key: CryptoKey, value: object, kid?: string) {
  // Binary data lives inside authenticated ciphertext, avoiding a second base64 pass.
  const packet = value as {
    message?: { data?: unknown; op?: string; kind?: string };
    value?: { bytes?: unknown };
  };
  const input =
    (packet.message?.op === "upload" || (packet.message?.op === "voice" && packet.message.kind === "part")) &&
    packet.message.data instanceof Uint8Array;
  const bytes = input ? packet.message?.data : packet.value?.bytes;
  let type = "omp-pocket-v1",
    plain: Uint8Array<ArrayBuffer>;
  if (bytes instanceof Uint8Array) {
    const meta = encoder.encode(
      JSON.stringify(
        input
          ? { ...value, message: { ...packet.message, data: null } }
          : { ...value, value: { ...packet.value, bytes: null } },
      ),
    );
    if (meta.length > 8192) throw Error("size");
    plain = new Uint8Array(4 + meta.length + bytes.length);
    new DataView(plain.buffer).setUint32(0, meta.length);
    plain.set(meta, 4);
    plain.set(bytes, 4 + meta.length);
    type = input ? "omp-piece-v2" : "omp-file-v1";
  } else plain = encoder.encode(JSON.stringify(value));
  return new CompactEncrypt(plain)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: type, ...(kid ? { kid } : {}) })
    .encrypt(key);
}
export async function unbox(key: CryptoKey, body: string) {
  const { plaintext, protectedHeader } = await compactDecrypt(body, key, {
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  const { typ } = protectedHeader;
  if (typ !== "omp-pocket-v1" && typ !== "omp-piece-v2" && typ !== "omp-file-v1") throw new Error("type");
  const binary = typ !== "omp-pocket-v1";
  const len = binary
    ? new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).getUint32(0)
    : 0;
  if (len > 8192 || (binary && len + 4 >= plaintext.byteLength)) throw Error("size");
  const obj = JSON.parse(decoder.decode(binary ? plaintext.subarray(4, len + 4) : plaintext));
  if (binary) {
    const bytes = plaintext.subarray(4 + len);
    if (
      typ === "omp-piece-v2" &&
      (obj.message?.op === "upload" || (obj.message?.op === "voice" && obj.message.kind === "part")) &&
      obj.message.data === null
    )
      obj.message.data = bytes;
    else if (typ === "omp-file-v1" && obj.value?.bytes === null) obj.value.bytes = bytes;
    else throw Error("type");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("packet");
  return obj;
}
export type Keys = {
  peer?: string;
  out: CryptoKey;
  input: CryptoKey;
  expires: number;
  delta?: true;
  kid?: string;
  device?: string;
  generation?: string;
};
export class Ended extends Error {}
export class ResumeUnavailable extends Error {}
export class Refused extends Error {}
async function post(
  path: string,
  input: CryptoKey,
  out: CryptoKey,
  message: object,
  signal?: AbortSignal,
  kid?: string,
  keepalive = false,
  peer?: string,
  alive?: () => void,
) {
  if (peer && (!validOrigin(peer) || path !== "/v1")) throw new Error("origin");
  const id = crypto.randomUUID();
  const body = await box(out, { id, at: Date.now(), message }, kid);
  const response = await transmit(path, body, keepalive, peer, signal);
  if (response.status === 401) throw new Ended("expired");
  if (response.status === 429) throw new Error("rate");
  if (!response.ok) throw new Error("network");
  const data = await unbox(input, alive ? await listen(response, alive) : await response.text());
  if (data.reply !== id) throw new Error("wrong reply");
  if (data.error) throw new Refused(data.error);
  return data.value;
}
// The same as text(), and `alive` is called for every part that arrives.
async function listen(response: Response, alive: () => void) {
  alive();
  const reader = response.body?.getReader();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  for (let text = ""; ; alive()) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
  }
}
function transmit(path: string, body: string, keepalive: boolean, peer?: string, signal?: AbortSignal) {
  return fetch(peer ? peer + "/peer/v1" : path, {
    method: "POST",
    headers: { "Content-Type": peer ? "text/plain" : "application/jose" },
    body,
    keepalive,
    credentials: peer ? "include" : "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
}

// WebKit may suspend crypto before an unload handler's first await. Seal a
// one-use, audio-free cancellation while the page is still in the foreground.
export async function voicePart(keys: Keys, q: Extract<VoiceRequest, { kind: "part" }>, signal: AbortSignal) {
  if (keys.peer && !validOrigin(keys.peer)) throw Error("origin");
  const { op, id, room, scope, epoch } = q;
  const message = { op, id, room, scope, epoch, kind: "cancel" } satisfies VoiceRequest;
  const cancel = await box(keys.out, { id: crypto.randomUUID(), at: Date.now(), message }, keys.kid);
  signal.throwIfAborted();
  const stop = () => {
    void transmit("/v1", cancel, true, keys.peer, AbortSignal.timeout(4000)).catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await call(keys, q, signal);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
export async function pair(invite: string, origin = "", signal?: AbortSignal): Promise<Keys> {
  const key = await importKey(invite);
  // The second secret is generated in the browser, never returned by the Mac to a link holder.
  const fromPhone = secret(),
    fromMac = secret();
  const { expires } = await post(origin + "/pair", key, key, { op: "pair", fromPhone, fromMac }, signal);
  return {
    delta: true,
    out: await importKey(fromPhone, ["encrypt"]),
    input: await importKey(fromMac, ["decrypt"]),
    expires,
  };
}
export const sleeping = (keys: Keys, hold?: string[]) =>
  post("/v1", keys.input, keys.out, { op: "away", hold }, undefined, keys.kid, true, keys.peer);
export const call = (keys: Keys, message: object, signal?: AbortSignal, alive?: () => void) =>
  post("/v1", keys.input, keys.out, message, signal, keys.kid, false, keys.peer, alive);

// Two fresh symmetric keys are wrapped to a single-use Mac public key.
// Identity and delivery of the web code still rely on the Cloudflare-protected origin.
export async function enterTrial(
  origin = "",
  signal?: AbortSignal,
  identity?: CryptoKeyPair,
  resume?: string,
  peer?: string,
  about: { kind?: string; by?: LoginBy } = {},
): Promise<Keys> {
  if (peer) {
    if (origin || !validOrigin(peer)) throw Error("origin");
    origin = peer + "/peer";
  }
  const options: RequestInit = {
    method: "POST",
    credentials: peer ? "include" : "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": peer ? "text/plain" : "application/jose" },
    signal,
  };
  async function exchange(path: "/trial" | "/enter", body: string) {
    // Keep parsing, trust checks and credential failures outside the retry
    // boundary. A manual pairing attempt is always one shot.
    try {
      const response = await fetch(origin + path, { ...options, body });
      if (response.ok) return await response.text();
      if (resume && (response.status === 408 || response.status === 429 || response.status >= 500))
        throw new ResumeUnavailable(response.status === 429 ? "rate" : "network");
      throw new Error("auth");
    } catch (error) {
      if (
        resume &&
        (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError"))
      )
        throw new ResumeUnavailable("network");
      throw error;
    }
  }
  const challenge = JSON.parse(await exchange("/trial", resume ? "resume:" + resume : "begin")) as {
    nonce: string;
    jwk: import("jose").JWK;
    host?: string;
    mux?: boolean;
    names?: boolean; // This host wants to know what kind of device asks, and whether its owner tapped.
  };
  // Use the actual HTTPS origin in the browser. Local Unix-socket fixtures
  // run without an HTTPS location and receive their host in the challenge.
  const host = peer
    ? new URL(peer).host
    : typeof location !== "undefined" && location.protocol === "https:"
      ? location.host
      : challenge.host;
  if (!host || (challenge.host !== undefined && challenge.host !== host)) throw new Error("origin");
  const { importJWK } = await import("jose");
  if (challenge.jwk.kty !== "EC" || challenge.jwk.crv !== "P-256" || challenge.jwk.d)
    throw new Error("format");
  const publicKey = await importJWK(challenge.jwk, "ECDH-ES");
  const id = crypto.randomUUID(),
    fromPhone = secret(),
    fromMac = secret();
  const signed = identity
    ? {
        point: base64url.encode(new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey))),
        sig: base64url.encode(
          new Uint8Array(
            await crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              identity.privateKey,
              binding(challenge.nonce, id, fromPhone, fromMac, host),
            ),
          ),
        ),
        ...(challenge.names ? about : {}),
      }
    : {};
  const body = await new CompactEncrypt(
    encoder.encode(JSON.stringify({ nonce: challenge.nonce, id, fromPhone, fromMac, ...signed })),
  )
    .setProtectedHeader({
      alg: "ECDH-ES",
      enc: "A256GCM",
      typ: "omp-pocket-lab-v1",
      ...(challenge.mux ? { kid: challenge.nonce } : {}),
    })
    .encrypt(publicKey);
  const reply = await exchange("/enter", body);
  const input = await importKey(fromMac, ["decrypt"]);
  const data = await unbox(input, reply);
  if (data.reply !== id || !Number.isSafeInteger(data.value?.expires)) throw new Error("reply");
  if (identity && data.value.pending && /^[A-F0-9]{8}$/.test(data.value.pending))
    throw new AwaitingDevice(data.value.pending, data.value.expires, data.value.others === true);
  if (identity && data.value.refused === true) throw new RefusedDevice("refused");
  if (identity && data.value.elsewhere === true) throw new OpenElsewhere("elsewhere");
  if (identity && data.value.wait === true)
    throw new OthersFirst(data.value.expires, data.value.paused === true);
  if (identity && data.value.terminal !== true) throw new Error("wrong service");
  return {
    delta: true,
    out: await importKey(fromPhone, ["encrypt"]),
    input,
    expires: data.value.expires,
    ...(peer ? { peer } : {}),
    ...(data.value.kid
      ? { kid: data.value.kid, device: data.value.device, generation: data.value.generation }
      : {}),
  };
}

export function binding(nonce: string, id: string, fromPhone: string, fromMac: string, host: string) {
  return encoder.encode(JSON.stringify([host + "/terminal/v3", nonce, id, fromPhone, fromMac]));
}
export class AwaitingDevice extends Error {
  constructor(
    readonly code: string,
    readonly until: number,
    readonly others = false, // A paired device can let this one in.
  ) {
    super("awaiting device");
  }
}
export class RefusedDevice extends Error {}
// Another page of this browser is in use.
export class OpenElsewhere extends Error {}
// Why a page logs in: by itself, because its owner asks once more after a refusal, or because the owner
// opens it here and may take over from another page of the same browser.
export const loginBy = ["page", "ask", "open"] as const;
export type LoginBy = (typeof loginBy)[number];
// Another device is asking, or several were refused just now and nobody may ask until then.
export class OthersFirst extends Error {
  constructor(
    readonly until: number,
    readonly paused = false,
  ) {
    super("wait");
  }
}
// All that a new device may say about itself. Its owner reads it before saying yes.
export const deviceKinds = ["iPhone", "iPad", "Mac", "Android", "Windows", "Linux"] as const;
export type DeviceKind = (typeof deviceKinds)[number];
export async function newIdentity() {
  return await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
}
