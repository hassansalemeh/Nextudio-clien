import crypto from "crypto";
import { sign, verify } from "jsonwebtoken";
import { isProduction } from "../../middleware/security";
import { Role } from "../../shared";

// The login token is a JWT signed with one secret that only the server knows (HS256). It says who logged in,
// in which company, with which role and under which session, and when it stops being valid. A token that was
// changed in any way, or signed with another secret, no longer matches its signature and is refused.

// What a token says. sessionId is the token's own id (the "jti" claim): the row of auth_sessions it belongs to.
export type SessionClaims = {
  userId: string;
  organizationId: string;
  role: Role;
  sessionId: string;
};

// HS256 signs with a 256-bit key, so a shorter secret would be the weakest part of the token
const MIN_SECRET_LENGTH = 32;

let developmentSecret: string | null = null;

// The signing secret, from the JWT_SECRET environment variable. In production there is no fallback: without
// it the server does not start (see assertJwtSecret). Outside production a missing secret is replaced by a
// random one made for this run, so nothing guessable ever signs a token; logins then end when the server
// restarts, which setting JWT_SECRET in server/.env avoids.
export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret) {
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `JWT_SECRET is too short: it must be at least ${MIN_SECRET_LENGTH} characters long`,
      );
    }
    return secret;
  }
  if (isProduction) {
    throw new Error(
      "JWT_SECRET is not set. The server cannot sign or check logins without it",
    );
  }
  if (!developmentSecret) {
    developmentSecret = crypto.randomBytes(48).toString("hex");
    console.warn(
      "[auth] JWT_SECRET is not set: using a random secret for this run, so logins end when the server restarts",
    );
  }
  return developmentSecret;
}

// Called once at startup (index.ts), so a missing or too short secret stops the server before it takes any request
export function assertJwtSecret() {
  jwtSecret();
}

export function newSessionId(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function signSessionToken(claims: SessionClaims, days: number): string {
  return sign({ org: claims.organizationId, role: claims.role }, jwtSecret(), {
    algorithm: "HS256",
    subject: claims.userId,
    jwtid: claims.sessionId,
    expiresIn: days * 24 * 60 * 60,
  });
}

// What the token says, or null when it must not be trusted: not a JWT, changed after it was signed, signed
// with another secret or another algorithm, expired, or missing one of its claims. The algorithm is named
// here and never read from the token itself, so a token can't choose how it is checked.
export function verifySessionToken(token: string): SessionClaims | null {
  const secret = jwtSecret();
  let payload: Record<string, unknown> | string;
  try {
    payload = verify(token, secret, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
  if (typeof payload === "string") return null;
  const { sub, org, role, jti, exp } = payload;
  if (
    typeof sub !== "string" ||
    typeof org !== "string" ||
    typeof jti !== "string" ||
    typeof exp !== "number"
  )
    return null;
  if (role !== Role.Admin && role !== Role.Employee) return null;
  return { userId: sub, organizationId: org, role, sessionId: jti };
}
