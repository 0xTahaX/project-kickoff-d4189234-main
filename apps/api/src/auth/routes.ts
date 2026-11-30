import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { SendMailOptions } from "nodemailer";
import type { AuthRepository, ProfileUpdate, User } from "../domain/auth.js";
import { ApiError } from "../http/errors.js";
import { validateBody } from "../http/request-validation.js";
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  profileSchema,
  registerSchema,
  resetPasswordSchema,
} from "./schemas.js";
import { hashPassword, verifyPassword } from "./password.js";
import { hashToken, createOpaqueToken } from "./tokens.js";
import { requireUser, SESSION_COOKIE } from "./middleware.js";
import { logSecurityEvent } from "../http/security-log.js";

export interface AuthConfig {
  nodeEnv: "development" | "test" | "production";
  appUrl: string;
}

export interface Mailer {
  sendMail(message: SendMailOptions): Promise<unknown>;
}

export interface AuthRouteOptions {
  repository: AuthRepository;
  config: AuthConfig;
  mailer: Mailer | null;
  mailFrom: string | undefined;
}

const SHORT_SESSION_MS = 12 * 60 * 60 * 1000;
const REMEMBER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TOKEN_MS = 60 * 60 * 1000;

// محدودیت‌ها برای یک سرور تک‌نمونه‌ای هستند؛ تولید چندنمونه‌ای به store مشترک نیاز دارد.
function authRateLimit(limit: number, windowMs: number) {
  return rateLimit({
    limit,
    windowMs,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => {
      response.status(429).json({
        code: "RATE_LIMIT",
        message: "تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.",
      });
    },
  });
}

function publicUser(user: User) {
  return {
    id: user.id,
    username: user.username,
    first_name: user.firstName,
    last_name: user.lastName,
    display_name: user.displayName ?? null,
    email: user.email,
    phone: user.phone ?? null,
    country: user.country ?? null,
    city: user.city ?? null,
    date_of_birth: user.dateOfBirth ? user.dateOfBirth.toISOString().slice(0, 10) : null,
    marital_status: user.maritalStatus ?? null,
    is_parent: user.isParent ?? null,
    children_count: user.childrenCount ?? null,
    preferred_language: user.preferredLanguage,
    primary_currency: user.primaryCurrency,
    calendar: user.calendar ?? "jalali",
    time_zone: user.timeZone ?? "Asia/Tehran",
    theme: user.theme ?? "light",
    role: user.role ?? "USER",
    onboarding_step: user.onboardingStep ?? 0,
    onboarding_completed_at: user.onboardingCompletedAt?.toISOString() ?? null,
    created_at: user.createdAt.toISOString(),
  };
}

// اپ same-origin است؛ SameSite=Lax هم کوکی را در درخواست‌های cross-site نمی‌فرستد و هم در
// Safari/Firefox پایدارتر از SameSite=None است. Secure فقط روی HTTPS (production) اضافه می‌شود
// تا توسعهٔ محلی روی http کار کند. CSRF جداگانه با Origin و X-Requested-With بررسی می‌شود.
function sessionCookieFlags(maxAge: number, secure: boolean): string {
  return [
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
    `Max-Age=${Math.floor(maxAge / 1000)}`,
  ].join("; ");
}

function setSessionCookie(
  response: Response,
  token: string,
  maxAge: number,
  secure: boolean,
) {
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${sessionCookieFlags(maxAge, secure)}`,
  );
}

function clearSessionCookie(response: Response, secure: boolean) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; ${sessionCookieFlags(0, secure)}`);
}

// نشست تازه می‌سازد و کوکی HttpOnly آن را تنظیم می‌کند؛ هم ثبت‌نام و هم ورود از آن استفاده می‌کنند.
async function startSession(
  repository: AuthRepository,
  request: Request,
  response: Response,
  user: User,
  remember: boolean,
  secureCookie: boolean,
): Promise<void> {
  // نشست قبلی همین مرورگر دور ریخته می‌شود تا توکن قدیمی معتبر نماند.
  if (request.authSession) await repository.deleteSession(request.authSession.tokenHash);
  const token = createOpaqueToken();
  const now = new Date();
  const duration = remember ? REMEMBER_SESSION_MS : SHORT_SESSION_MS;
  await repository.createSession({
    tokenHash: hashToken(token),
    userId: user.id,
    createdAt: now,
    expiresAt: new Date(now.getTime() + duration),
    userAgent: String(request.get("User-Agent") || "").slice(0, 300),
  });
  setSessionCookie(response, token, duration, secureCookie);
}

// مسیرهای احراز هویت فقط دادهٔ اعتبارسنجی‌شده را وارد سرویس ذخیره‌سازی می‌کنند.
export function createAuthRouter(options: AuthRouteOptions): Router {
  const { repository, config, mailer, mailFrom } = options;
  const router = Router();
  const secureCookie = config.nodeEnv === "production";

  router.post(
    "/register",
    authRateLimit(10, 60 * 60 * 1000),
    validateBody(registerSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof registerSchema.parse>;
      // بررسی پیش از درج، پیام روشن می‌دهد؛ یکتایی واقعی را index دیتابیس تضمین می‌کند.
      if (await repository.findUserByUsername(body.username))
        throw new ApiError(
          409,
          "USERNAME_IN_USE",
          "این نام کاربری قبلاً گرفته شده است.",
          { username: "این نام کاربری قبلاً گرفته شده است." },
        );
      const credential = await hashPassword(body.password);
      const user = await repository.createUser({
        id: randomUUID(),
        username: body.username,
        firstName: body.first_name || body.username,
        lastName: body.last_name,
        email: body.email ?? null,
        ...credential,
        acceptedTermsAt: new Date(),
      });
      // تأیید ایمیل بخشی از ثبت‌نام نیست؛ حساب بلافاصله فعال و وارد می‌شود.
      await startSession(repository, request, response, user, false, secureCookie);
      logSecurityEvent("registration_success", {
        ip: request.ip,
        username: user.username,
        route: "/api/auth/register",
      });
      response.status(201).json({
        message: "حساب ساخته شد و وارد شدید.",
        user: publicUser(user),
      });
    },
  );

  router.post(
    "/login",
    authRateLimit(12, 15 * 60 * 1000),
    validateBody(loginSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof loginSchema.parse>;
      const user = await repository.findUserByUsername(body.username);
      if (!user || !(await verifyPassword(body.password, user))) {
        logSecurityEvent("login_failure", {
          ip: request.ip,
          username: body.username,
          route: "/api/auth/login",
          reason: "invalid_credentials",
        });
        throw new ApiError(401, "INVALID_CREDENTIALS", "نام کاربری یا گذرواژه درست نیست.");
      }

      await startSession(repository, request, response, user, body.remember, secureCookie);
      logSecurityEvent("login_success", {
        ip: request.ip,
        username: user.username,
        route: "/api/auth/login",
      });
      response.json({ user: publicUser(user) });
    },
  );

  router.post(
    "/forgot-password",
    authRateLimit(5, 60 * 60 * 1000),
    validateBody(forgotPasswordSchema),
    async (request, response) => {
      if (!mailer || !mailFrom)
        throw new ApiError(
          503,
          "EMAIL_NOT_CONFIGURED",
          "ارسال ایمیل بازیابی در تنظیمات سرور فعال نشده است.",
        );
      const body = request.body as ReturnType<typeof forgotPasswordSchema.parse>;
      logSecurityEvent("password_reset_requested", {
        ip: request.ip,
        username: body.email,
        route: "/api/auth/forgot-password",
      });
      const user = await repository.findUserByEmail(body.email);
      if (user && user.email) {
        const token = createOpaqueToken();
        await repository.createPasswordReset(
          hashToken(token),
          user.id,
          new Date(Date.now() + RESET_TOKEN_MS),
        );
        const link = `${config.appUrl}/legacy/index.html?reset=${encodeURIComponent(token)}`;
        try {
          await mailer.sendMail({
            from: mailFrom,
            to: user.email,
            subject: "بازیابی گذرواژهٔ دارا",
            text: `برای تعیین گذرواژهٔ جدید، این لینک را تا یک ساعت آینده باز کنید:\n${link}`,
            html: `<p>برای تعیین گذرواژهٔ جدید، لینک زیر را تا یک ساعت آینده باز کنید:</p><p><a href="${link}">بازیابی گذرواژه</a></p>`,
          });
        } catch {
          await repository.deletePasswordReset(hashToken(token));
          logSecurityEvent("password_reset_requested", {
            ip: request.ip,
            username: body.email,
            route: "/api/auth/forgot-password",
            reason: "delivery_failed",
          });
          throw new ApiError(
            502,
            "EMAIL_DELIVERY_FAILED",
            "ارسال ایمیل بازیابی انجام نشد. کمی بعد دوباره تلاش کنید.",
          );
        }
      }
      response.json({
        message: "اگر برای این ایمیل حسابی وجود داشته باشد، لینک بازیابی ارسال می‌شود.",
      });
    },
  );

  router.post(
    "/reset-password",
    authRateLimit(10, 60 * 60 * 1000),
    validateBody(resetPasswordSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof resetPasswordSchema.parse>;
      const credential = await hashPassword(body.new_password);
      // مصرف اتمیک: اگر توکن قبلاً استفاده/منقضی شده باشد، گذرواژه تغییر نمی‌کند.
      const consumed = await repository.consumePasswordReset(
        hashToken(body.token),
        new Date(),
        credential,
      );
      if (!consumed) {
        logSecurityEvent("authorization_denied", {
          ip: request.ip,
          route: "/api/auth/reset-password",
          reason: "invalid_or_used_reset_token",
        });
        throw new ApiError(
          400,
          "INVALID_RESET_TOKEN",
          "لینک بازیابی معتبر نیست یا زمان آن گذشته است.",
        );
      }
      logSecurityEvent("password_reset_completed", {
        ip: request.ip,
        route: "/api/auth/reset-password",
      });
      clearSessionCookie(response, secureCookie);
      response.json({ message: "گذرواژه تغییر کرد." });
    },
  );

  router.post("/logout", async (request, response) => {
    if (request.authSession) await repository.deleteSession(request.authSession.tokenHash);
    if (request.authUser)
      logSecurityEvent("logout", {
        ip: request.ip,
        username: request.authUser.username,
        route: "/api/auth/logout",
      });
    clearSessionCookie(response, secureCookie);
    response.status(204).end();
  });

  router.post(
    "/change-password",
    authRateLimit(10, 15 * 60 * 1000),
    requireUser,
    validateBody(changePasswordSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof changePasswordSchema.parse>;
      if (!(await verifyPassword(body.current_password, request.authUser))) {
        logSecurityEvent("authorization_denied", {
          ip: request.ip,
          username: request.authUser!.username,
          route: "/api/auth/change-password",
          reason: "invalid_current_password",
        });
        throw new ApiError(400, "INVALID_PASSWORD", "گذرواژه‌ی فعلی درست نیست.");
      }
      const credential = await hashPassword(body.new_password);
      await repository.changePassword(
        request.authUser!.id,
        credential,
        request.authSession!.tokenHash,
      );
      logSecurityEvent("password_changed", {
        ip: request.ip,
        username: request.authUser!.username,
        route: "/api/auth/change-password",
      });
      response.json({ message: "گذرواژه تغییر کرد." });
    },
  );

  router.get("/sessions", requireUser, async (request, response) => {
    const sessions = await repository.listSessions(request.authUser!.id, new Date());
    response.json(
      sessions.map((session) => ({
        current: session.tokenHash === request.authSession!.tokenHash,
        device: session.userAgent || "دستگاه نامشخص",
        last_seen: session.lastSeenAt.toISOString(),
      })),
    );
  });

  router.get("/health", (_request, response) => response.json({ status: "ok" }));
  return router;
}

export function createProfileRouter(
  repository: AuthRepository,
  secureCookie: boolean,
): Router {
  const router = Router();

  router.get("/", requireUser, (request, response) => {
    response.json(publicUser(request.authUser!));
  });

  router.patch(
    "/",
    authRateLimit(30, 15 * 60 * 1000),
    requireUser,
    validateBody(profileSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof profileSchema.parse>;
      const update: ProfileUpdate = {};
      const emptyToNull = (value: string | null): string | null =>
        value === "" ? null : value;
      if (body.first_name !== undefined) update.firstName = body.first_name;
      if (body.last_name !== undefined) update.lastName = body.last_name;
      if (body.display_name !== undefined) update.displayName = emptyToNull(body.display_name ?? null);
      if (body.phone !== undefined) update.phone = emptyToNull(body.phone ?? null);
      if (body.country !== undefined) update.country = emptyToNull(body.country ?? null);
      if (body.city !== undefined) update.city = emptyToNull(body.city ?? null);
      if (body.marital_status !== undefined)
        update.maritalStatus = emptyToNull(body.marital_status ?? null);
      if (body.is_parent !== undefined) update.isParent = body.is_parent;
      if (body.children_count !== undefined) update.childrenCount = body.children_count;
      if (body.calendar !== undefined) update.calendar = body.calendar;
      if (body.theme !== undefined) update.theme = body.theme;
      if (body.onboarding_step !== undefined) update.onboardingStep = body.onboarding_step;
      if (body.onboarding_completed !== undefined)
        update.onboardingCompletedAt = body.onboarding_completed ? new Date() : null;
      if (body.date_of_birth !== undefined) {
        if (body.date_of_birth === null || body.date_of_birth === "") {
          update.dateOfBirth = null;
        } else {
          const parsed = new Date(`${body.date_of_birth}T00:00:00.000Z`);
          if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== body.date_of_birth || parsed > new Date())
            throw new ApiError(400, "INVALID_DATE", "تاریخ تولد معتبر نیست.");
          update.dateOfBirth = parsed;
        }
      }
      if (body.time_zone !== undefined) {
        try {
          new Intl.DateTimeFormat("en", { timeZone: body.time_zone });
        } catch {
          throw new ApiError(400, "INVALID_TIMEZONE", "منطقهٔ زمانی معتبر نیست.");
        }
        update.timeZone = body.time_zone;
      }
      if (body.preferred_language !== undefined)
        update.preferredLanguage = body.preferred_language;
      if (body.primary_currency !== undefined) {
        // تغییر ارز اصلی، ارز تراکنش‌های موجود را بازنویسی نمی‌کند؛ برای جلوگیری از دفتر چندارزی
        // ناخواسته، پس از ثبت حساب اجازهٔ تغییر داده نمی‌شود.
        if (
          body.primary_currency !== request.authUser!.primaryCurrency &&
          (await repository.hasLedgerEntries(request.authUser!.id))
        )
          throw new ApiError(
            409,
            "CURRENCY_LOCKED",
            "پس از ثبت حساب یا تراکنش، ارز اصلی قابل تغییر نیست.",
          );
        update.primaryCurrency = body.primary_currency;
      }
      const user = await repository.updateProfile(request.authUser!.id, update);
      response.json(publicUser(user));
    },
  );

  router.delete(
    "/",
    authRateLimit(5, 60 * 60 * 1000),
    requireUser,
    validateBody(deleteAccountSchema),
    async (request, response) => {
      const body = request.body as ReturnType<typeof deleteAccountSchema.parse>;
      if (!(await verifyPassword(body.password, request.authUser)))
        throw new ApiError(400, "INVALID_PASSWORD", "گذرواژه درست نیست.");
      await repository.deleteUser(request.authUser!.id);
      logSecurityEvent("account_deleted", {
        ip: request.ip,
        username: request.authUser!.username,
        route: "/api/me",
      });
      clearSessionCookie(response, secureCookie);
      response.status(204).end();
    },
  );

  return router;
}
