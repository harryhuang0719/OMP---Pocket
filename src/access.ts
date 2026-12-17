// Reserved test origins. Every deployed server must supply its own site.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
export const HOST = "pocket.example.invalid";
export const ISSUER = "https://access.example.invalid";
export type Identity = { email: string; aud: string };
export type Site = { host: string; team: string };

export function accessSite(site: Site) {
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (
    !site ||
    typeof site.host !== "string" ||
    typeof site.team !== "string" ||
    site.host.length > 253 ||
    site.host.split(".").length < 3 ||
    !site.host.split(".").every((s) => label.test(s)) ||
    !/[a-z]/.test(site.host.split(".").at(-1)!) ||
    !label.test(site.team)
  )
    throw Error("invalid Access hostname or team");
  // Never use a URL, key set or issuer taken from the request/token.
  return { host: site.host, issuer: "https://" + site.team + ".cloudflareaccess.com" };
}
export function authorize(identity: Identity, jwks?: JWTVerifyGetKey, site?: Site) {
  const { host, issuer } = site === undefined ? { host: HOST, issuer: ISSUER } : accessSite(site);
  const keys =
    jwks ?? createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs"), { timeoutDuration: 6000 });
  if (
    !identity ||
    typeof identity.aud !== "string" ||
    typeof identity.email !== "string" ||
    !/^[0-9a-f]{64}$/.test(identity.aud) ||
    !/^[^@\s]+@[^@\s]+$/.test(identity.email)
  )
    throw new Error("bad Access configuration");
  return async (headers: Headers) => {
    const assertion = headers.get("Cf-Access-Jwt-Assertion");
    if (
      !assertion ||
      assertion.length > 16384 ||
      assertion.includes(",") ||
      headers.get("host")?.toLowerCase() !== host
    )
      return false;
    try {
      const { payload: p } = await jwtVerify(assertion, keys, {
        issuer,
        audience: identity.aud,
        algorithms: ["RS256"],
        requiredClaims: ["iat", "exp", "sub", "email"],
        clockTolerance: 5,
      });
      return (
        p.type === "app" &&
        typeof p.sub === "string" &&
        !!p.sub &&
        typeof p.email === "string" &&
        p.email.toLowerCase() === identity.email.toLowerCase() &&
        typeof p.iat === "number" &&
        p.iat <= Date.now() / 1000 + 5
      );
    } catch {
      return false;
    }
  };
}
