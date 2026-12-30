import { compactDecrypt, generateKeyPair, exportJWK, base64url } from "jose";
import {
  secret,
  importKey,
  binding,
  deviceKinds,
  loginBy,
  type DeviceKind,
  type LoginBy,
} from "./channel.ts";

export async function issueChallenge(expires: number, terminal: boolean, host: string) {
  const { publicKey, privateKey } = await generateKeyPair("ECDH-ES", { crv: "P-256", extractable: false });
  const nonce = secret();
  const jwk = await exportJWK(publicKey);
  return {
    expires,
    jwk,
    nonce,
    async consume(payload: string) {
      const { plaintext, protectedHeader } = await compactDecrypt(payload, privateKey, {
        keyManagementAlgorithms: ["ECDH-ES"],
        contentEncryptionAlgorithms: ["A256GCM"],
      });
      if (
        protectedHeader.typ !== "omp-pocket-lab-v1" ||
        (protectedHeader.epk as { crv?: string })?.crv !== "P-256"
      )
        throw new Error("format");
      const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
      if (
        !data ||
        data.nonce !== nonce ||
        data.fromPhone === data.fromMac ||
        typeof data.fromPhone !== "string" ||
        typeof data.fromMac !== "string" ||
        typeof data.id !== "string" ||
        !/^[0-9a-f-]{36}$/.test(data.id) ||
        // A page from before says neither what device it is on, nor why it logs in.
        ("kind" in data && !(terminal && deviceKinds.includes(data.kind))) ||
        ("by" in data && !(terminal && loginBy.includes(data.by))) ||
        Object.keys(data)
          .filter((k) => k !== "kind" && k !== "by")
          .sort()
          .join(",") !== (terminal ? "fromMac,fromPhone,id,nonce,point,sig" : "fromMac,fromPhone,id,nonce")
      )
        throw new Error("challenge");
      if (terminal) {
        if (
          typeof data.point !== "string" ||
          !/^B[\w-]{86}$/.test(data.point) ||
          typeof data.sig !== "string" ||
          !/^[\w-]{86}$/.test(data.sig)
        )
          throw new Error("proof");
        const raw = Uint8Array.from(base64url.decode(data.point));
        const s = Uint8Array.from(base64url.decode(data.sig));
        if (
          raw.length !== 65 ||
          s.length !== 64 ||
          base64url.encode(raw) !== data.point ||
          base64url.encode(s) !== data.sig
        )
          throw new Error("proof");
        const check = await crypto.subtle.importKey(
          "raw",
          raw,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        );
        if (
          !(await crypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" },
            check,
            s,
            binding(nonce, data.id, data.fromPhone, data.fromMac, host),
          ))
        )
          throw new Error("proof");
      }
      return {
        point: terminal ? data.point : undefined,
        kind: data.kind as DeviceKind | undefined,
        by: data.by as LoginBy | undefined,
        id: data.id,
        fromPhone: await importKey(data.fromPhone, ["decrypt"]),
        fromMac: await importKey(data.fromMac, ["encrypt"]),
      };
    },
  };
}
