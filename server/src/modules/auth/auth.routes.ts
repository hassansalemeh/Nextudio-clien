import type { Express } from "express";
import { allow, authenticate } from "../../middleware/auth";
import { tooMany } from "../../middleware/security";
import { validate } from "../../middleware/validate";
import { describeError, Role } from "../../shared";
import { loginBody } from "./auth.schemas";
import * as authRepository from "./auth.repository";
import {
  appRole,
  cookieOptions,
  createSession,
  DUMMY_HASH,
  endSession,
  failedLoginsByEmail,
  loadUser,
  loginByAddress,
  sessionToken,
  SESSION_COOKIE,
  SESSION_DAYS,
  verifyPassword,
} from "./auth.service";

// Registers /api/auth/* only. The global authenticate + enforceRole gate for every other /api route is
// applied directly in app.ts, right after this call, so the registration order stays exactly as before.
export function registerAuthRoutes(app: Express) {
  app.post(
    "/api/auth/login",
    validate({ body: loginBody }),
    async (req, res) => {
      const { email, password } = req.body;

      // throttle guessing: per address, and per email address after repeated failures
      const emailKey = email.toLowerCase();
      const addressWait = loginByAddress.hit(req.ip ?? "unknown");
      if (addressWait > 0)
        return tooMany(
          res,
          addressWait,
          "Too many login attempts. Please try again later.",
        );
      const lockedFor = failedLoginsByEmail.blockedFor(emailKey);
      if (lockedFor > 0)
        return tooMany(
          res,
          lockedFor,
          "Too many failed logins for this account. Please try again later.",
        );

      try {
        const row = await authRepository.selectUserByEmail(email);
        // verify against a dummy hash for unknown emails so the response time doesn't reveal whether the account exists
        const valid = verifyPassword(
          password,
          row ? row.password_hash : DUMMY_HASH,
        );
        if (!row || !valid) {
          failedLoginsByEmail.fail(emailKey);
          console.warn(`[auth] failed login for ${emailKey} from ${req.ip}`);
          return res.status(401).json({ error: "Invalid email or password" });
        }
        // The company this session opens. One company: that one. Several: the oldest for now
        // (a company switcher comes later). None: the user can't open anything.
        const organizationMembers =
          await authRepository.selectOrganizationMembersByUser(row.id);
        if (organizationMembers.length === 0) {
          return res
            .status(403)
            .json({ error: "This account does not belong to any company" });
        }
        const token = await createSession(
          row.id,
          organizationMembers[0].organization_id,
          appRole(organizationMembers[0].role),
        );
        const user = await loadUser(token);
        if (!user) {
          return res.status(401).json({ error: "This account is inactive" });
        }
        failedLoginsByEmail.reset(emailKey);
        res.cookie(SESSION_COOKIE, token, {
          ...cookieOptions,
          maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
        });
        res.json({ user });
      } catch (err) {
        // the visitor only sees a generic message; the real cause goes to the server log (with secrets removed)
        console.error(
          "[auth] login failed with a server error:",
          describeError(err),
        );
        res.status(500).json({ error: "Login failed" });
      }
    },
  );

  app.get(
    "/api/auth/me",
    authenticate,
    allow(Role.Admin, Role.Employee),
    (req, res) => {
      res.json({ user: req.user });
    },
  );

  app.post(
    "/api/auth/logout",
    authenticate,
    allow(Role.Admin, Role.Employee),
    async (req, res) => {
      try {
        await endSession(sessionToken(req)!);
        res.clearCookie(SESSION_COOKIE, cookieOptions);
        res.json({ ok: true });
      } catch {
        res.status(500).json({ error: "Logout failed" });
      }
    },
  );
}
