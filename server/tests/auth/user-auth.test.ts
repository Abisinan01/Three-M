import type { IGoogleAuthService } from "@application/interfaces/services/externals/google-auth.service.interface";
import { ForgotPasswordUseCase } from "@application/use_cases/auth/forgot-password.usecase";
import { GoogleAuthUseCase } from "@application/use_cases/auth/google-auth.usecase";
import { RefreshTokenUseCase } from "@application/use_cases/auth/refresh-token.usecase";
import { ResetPasswordUseCase } from "@application/use_cases/auth/reset-password.usecase";
import { UserLoginUseCase } from "@application/use_cases/auth/user-login.usecase";
import { LogoutUseCase } from "@application/use_cases/auth/user-logout.usecase";
import { UserSignupUseCase } from "@application/use_cases/auth/user-signup.usecase";
import { VerifyTwoFactorUseCase } from "@application/use_cases/auth/verify-2fa.usecase";
import { ForgotPasswordResendOtpUseCase } from "@application/use_cases/otp-verification/forgot-pass-otp-resend.usecase";
import { ForgotPasswordOtpVerifyUseCase } from "@application/use_cases/otp-verification/forgot-pass-otp-verify.usecase";
import { ResendOtpUseCase } from "@application/use_cases/otp-verification/signup-resend-otp.usecase";
import { SignupVerifyOtpUseCase } from "@application/use_cases/otp-verification/signup-verify-otp.usecase";
import { AuthProvider } from "@domain/enum/users/auth-provider.enum";
import { TwoFactorAuthSetup } from "@infrastructure/providers/2fa-security/2fa-auth-setup.provider";
import { TwoFactorAuthVerify } from "@infrastructure/providers/2fa-security/2fa-auth-verify.provider";
import { PasswordHashingService } from "@infrastructure/providers/hashing/password-hashing.provider";
import { JwtProvider } from "@infrastructure/providers/jwt/jwt.provider";
import { AuthController } from "@presentation/http/controllers/auth/auth.controller";
import { authenticator } from "otplib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRedis } from "../helpers/fake-redis";
import { fakeEmail, fakeHashing, InMemoryUsers, USER_ID } from "../helpers/fixtures";
import { serve, toCookieHeader } from "../helpers/http";

// The real auth router asks the DI container for its controller. Supplying one here
// avoids building the full container, which would open queue and database connections.
const di = vi.hoisted(() => ({ controller: undefined as unknown }));
vi.mock("@infrastructure/inversify_di/container", () => ({
  container: { get: () => di.controller },
}));

const EMAIL = "user@example.com";
const tokens = new JwtProvider();
const wrongCode = (code: string) => (code === "111111" ? "222222" : "111111");

const build = (users: InMemoryUsers) => {
  const email = fakeEmail();
  const repo = users.asRepository();
  const google = { verifyToken: vi.fn() };
  return {
    users,
    email,
    google,
    signup: new UserSignupUseCase(repo, fakeHashing, email),
    login: new UserLoginUseCase(repo, fakeHashing, new TwoFactorAuthSetup()),
    verify2fa: new VerifyTwoFactorUseCase(repo, tokens, new TwoFactorAuthVerify()),
    refresh: new RefreshTokenUseCase(tokens, repo),
    logout: new LogoutUseCase(),
    forgot: new ForgotPasswordUseCase(repo, email),
    verifySignup: new SignupVerifyOtpUseCase(repo),
    resendSignup: new ResendOtpUseCase(email),
    verifyForgot: new ForgotPasswordOtpVerifyUseCase(repo),
    resendForgot: new ForgotPasswordResendOtpUseCase(repo, email),
    reset: new ResetPasswordUseCase(repo, fakeHashing),
    googleAuth: new GoogleAuthUseCase(google as unknown as IGoogleAuthService, repo, tokens),
  };
};

const signupForm = {
  fullName: "Test User",
  email: EMAIL,
  phone: "9876543210",
  password: "Passw0rd!",
  confirmPassword: "Passw0rd!",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("full journey over HTTP, through the real auth routes", () => {
  it("signs up, verifies, logs in with 2FA and refreshes the session", async () => {
    const app = build(new InMemoryUsers());
    di.controller = new AuthController(
      app.signup,
      app.login,
      app.verify2fa,
      app.refresh,
      app.forgot,
      app.verifySignup,
      app.resendSignup,
      app.verifyForgot,
      app.resendForgot,
      app.reset,
      app.googleAuth,
    );
    const { default: authRoutes } = await import("@presentation/http/routes/auth/auth.routes");
    const server = await serve("/api/auth", authRoutes);
    const post = (path: string, body: unknown, cookie?: string) =>
      server.request(`/api/auth${path}`, { method: "POST", body, cookie });

    try {
      const invalid = await post("/signup", { ...signupForm, password: "weak" });
      expect(invalid.status).toBe(400);
      expect(invalid.body.data.errors).toHaveProperty("password");

      expect((await post("/signup", signupForm)).status).toBe(200);
      expect(app.users.rows.size).toBe(0); // nothing saved until the email is verified

      const otp = app.email.codes.get(EMAIL);
      expect((await post("/verify-otp", { email: EMAIL, otp })).status).toBe(200);
      const [saved] = app.users.rows.values();
      expect(saved).toMatchObject({ email: EMAIL, role: "user", isBlocked: false });
      expect(saved.password).toBe("hashed-Passw0rd!");

      const login = await post("/login", { email: EMAIL, password: "Passw0rd!" });
      expect(login.status).toBe(201);
      expect(login.setCookies).toEqual([]); // a password alone does not log you in

      const secret = [...app.users.rows.values()][0].twoFactorSecret as string;
      const verified = await post("/two-factor-verify", {
        email: EMAIL,
        token: authenticator.generate(secret),
      });
      expect(verified.status).toBe(200);
      expect(verified.setCookies).toHaveLength(2);
      for (const cookie of verified.setCookies) {
        expect(cookie).toMatch(/HttpOnly/);
        expect(cookie).toMatch(/Secure/);
        expect(cookie).toMatch(/SameSite=Lax/);
      }
      expect(JSON.stringify(verified.body)).not.toContain(secret);
      expect(JSON.stringify(verified.body)).not.toContain("hashed-");

      const refreshed = await post("/refresh", {}, toCookieHeader(verified.setCookies));
      expect(refreshed.status).toBe(201);
      expect(refreshed.setCookies).toEqual([expect.stringMatching(/^accessToken=.+/)]);

      expect((await post("/refresh", {})).status).toBe(401);
    } finally {
      await server.close();
    }
  }, 30_000); // loading the real routes is slow on a cold start
});

describe("signup", () => {
  it.each([
    ["email", { phone: "9000000000" }, "Email already exists"],
    ["phone number", { email: "other@example.com" }, "Phone number already exists"],
  ])("rejects a duplicate %s without sending a code", async (_name, change, message) => {
    const app = build(new InMemoryUsers({}));
    await expect(app.signup.execute({ ...signupForm, ...change })).rejects.toMatchObject({
      statusCode: 409,
      message,
    });
    expect(app.email.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("rejects a wrong code, and accepts the right one only once", async () => {
    const app = build(new InMemoryUsers());
    await app.signup.execute(signupForm);
    const otp = app.email.codes.get(EMAIL) as string;

    await expect(
      app.verifySignup.execute({ email: EMAIL, otp: wrongCode(otp) }),
    ).rejects.toThrow("Invalid OTP");
    await app.verifySignup.execute({ email: EMAIL, otp });
    await expect(app.verifySignup.execute({ email: EMAIL, otp })).rejects.toThrow("OTP expired");
    expect(app.users.rows.size).toBe(1);
  });

  it("rejects a code after five minutes", async () => {
    vi.useFakeTimers();
    const app = build(new InMemoryUsers());
    await app.signup.execute(signupForm);
    const otp = app.email.codes.get(EMAIL) as string;
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await expect(app.verifySignup.execute({ email: EMAIL, otp })).rejects.toThrow("OTP expired");
  });

  it("limits resends to one per 30 seconds and five in total", async () => {
    vi.useFakeTimers();
    const app = build(new InMemoryUsers());
    await app.signup.execute(signupForm);

    await expect(app.resendSignup.execute({ email: EMAIL })).rejects.toThrow("wait 30 seconds");
    for (let count = 1; count <= 5; count++) {
      vi.advanceTimersByTime(30_000);
      expect(await app.resendSignup.execute({ email: EMAIL })).toMatchObject({
        resendCount: count,
      });
    }
    vi.advanceTimersByTime(30_000);
    await expect(app.resendSignup.execute({ email: EMAIL })).rejects.toThrow("Maximum resend");

    // The signup details survive a resend.
    await app.verifySignup.execute({ email: EMAIL, otp: app.email.codes.get(EMAIL) as string });
    expect(app.users.rows.size).toBe(1);
  });
});

describe("login", () => {
  const credentials = { email: EMAIL, password: "password" };

  it.each([
    ["an unknown email", { email: "nobody@example.com" }, {}, 404],
    ["a wrong password", { password: "nope" }, {}, 401],
    ["a blocked account", {}, { isBlocked: true }, 403],
    ["a Google account", {}, { password: null, authProvider: AuthProvider.GOOGLE }, 401],
  ])("rejects %s", async (_name, input, user, statusCode) => {
    const app = build(new InMemoryUsers(user));
    await expect(app.login.execute({ ...credentials, ...input })).rejects.toMatchObject({
      statusCode,
    });
  });

  it("sets up 2FA on the first login and keeps the same secret afterwards", async () => {
    const app = build(new InMemoryUsers({}));
    const first = await app.login.execute(credentials);
    const secret = app.users.rows.get(USER_ID)?.twoFactorSecret;
    expect(first).toEqual({ required2FASetup: true, qrCode: expect.stringMatching(/^data:image/) });
    expect(secret).toBeTruthy();

    const second = await app.login.execute(credentials);
    // Current behaviour, worth reviewing: the QR code contains the 2FA secret and is
    // returned on every login, so knowing the password is enough to pass 2FA.
    expect(second).toEqual({ required2FASetup: false, qrCode: first.qrCode });
    expect(app.users.rows.get(USER_ID)?.twoFactorSecret).toBe(secret);
  });

  it("hashes passwords with argon2 and verifies them", async () => {
    const hashing = new PasswordHashingService();
    const hash = await hashing.hash("Passw0rd!");
    expect(hash).toMatch(/^\$argon2/);
    expect(await hashing.verify("Passw0rd!", hash)).toBe(true);
    expect(await hashing.verify("wrong", hash)).toBe(false);
  });
});

describe("two-factor check", () => {
  const secret = "JBSWY3DPEHPK3PXP";

  it("rejects a user who has not set up 2FA", async () => {
    const app = build(new InMemoryUsers({}));
    await expect(app.verify2fa.execute({ email: EMAIL, token: "123456" })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("rejects a wrong code and stores no session", async () => {
    const app = build(new InMemoryUsers({ twoFactorSecret: secret }));
    const token = wrongCode(authenticator.generate(secret));
    await expect(app.verify2fa.execute({ email: EMAIL, token })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(await fakeRedis.hgetall(`refresh_token:${USER_ID}`)).toEqual({});
  });

  it("issues tokens that identify the user and their role", async () => {
    const app = build(new InMemoryUsers({ twoFactorSecret: secret }));
    const session = await app.verify2fa.execute({
      email: EMAIL,
      token: authenticator.generate(secret),
    });
    expect(tokens.verifyJwtTokens(session.accessToken, "access")).toMatchObject({
      id: USER_ID,
      role: "user",
    });
    expect(await fakeRedis.hgetall(`refresh_token:${USER_ID}`)).toEqual({
      refreshToken: session.refreshToken,
    });
  });
});

describe("refresh and logout", () => {
  let app: ReturnType<typeof build>;
  let refreshToken: string;

  beforeEach(async () => {
    app = build(new InMemoryUsers({}));
    refreshToken = tokens.generateRefreshToken({ id: USER_ID });
    await fakeRedis.hset(`refresh_token:${USER_ID}`, "refreshToken", refreshToken);
  });

  it("issues a new access token", async () => {
    const { accessToken } = await app.refresh.execute({ refreshToken });
    expect(tokens.verifyJwtTokens(accessToken, "access")).toMatchObject({ id: USER_ID });
  });

  it("rejects a token that is not the one stored for the user", async () => {
    const other = tokens.generateRefreshToken({ id: USER_ID, session: "other" });
    await expect(app.refresh.execute({ refreshToken: other })).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("rejects the refresh token after logout", async () => {
    await app.logout.execute({ userId: USER_ID });
    await expect(app.refresh.execute({ refreshToken })).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("password reset", () => {
  const verifiedReset = async (app: ReturnType<typeof build>) => {
    await app.forgot.execute({ email: EMAIL });
    return app.verifyForgot.execute({
      email: EMAIL,
      otp: app.email.codes.get(EMAIL) as string,
    });
  };
  const newPassword = { email: EMAIL, password: "NewPass1!", confirmPassword: "NewPass1!" };

  it("changes the password once per reset token", async () => {
    const app = build(new InMemoryUsers({}));
    const { resetToken } = await verifiedReset(app);
    await app.reset.execute({ ...newPassword, resetToken });
    expect(app.users.rows.get(USER_ID)?.password).toBe("hashed-NewPass1!");
    await expect(app.reset.execute({ ...newPassword, resetToken })).rejects.toThrow(
      "Reset token expired",
    );
  });

  it("rejects a wrong code", async () => {
    const app = build(new InMemoryUsers({}));
    await app.forgot.execute({ email: EMAIL });
    const otp = wrongCode(app.email.codes.get(EMAIL) as string);
    await expect(app.verifyForgot.execute({ email: EMAIL, otp })).rejects.toThrow("Invalid OTP");
  });

  it("rejects an unknown reset token and leaves the password alone", async () => {
    const app = build(new InMemoryUsers({}));
    await expect(
      app.reset.execute({ ...newPassword, resetToken: "made-up" }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(app.users.rows.get(USER_ID)?.password).toBe("hashed-password");
  });

  it("is not available to Google accounts", async () => {
    const app = build(new InMemoryUsers({ authProvider: AuthProvider.GOOGLE }));
    await expect(app.forgot.execute({ email: EMAIL })).rejects.toMatchObject({ statusCode: 400 });
    expect(app.email.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("rejects a reset token issued to a different account", async () => {
    const victim = { id: "64b000000000000000000002", email: "victim@example.com" };
    const app = build(new InMemoryUsers({}, victim));
    const { resetToken } = await verifiedReset(app);
    await expect(
      app.reset.execute({ ...newPassword, email: victim.email, resetToken }),
    ).rejects.toMatchObject({ statusCode: 400, message: "Reset token is invalid" });
    expect(app.users.rows.get(victim.id)?.password).toBe("hashed-password");
  });
});

describe("Google login", () => {
  const profile = {
    email: "new@example.com",
    emailVerified: true,
    id: "google-1",
    name: "New User",
    avatar: "https://example.com/a.png",
  };

  it("creates an account on first login and reuses it afterwards", async () => {
    const app = build(new InMemoryUsers());
    app.google.verifyToken.mockResolvedValue(profile);
    await app.googleAuth.execute({ provider: "google", token: "t" });
    const second = await app.googleAuth.execute({ provider: "google", token: "t" });
    expect(app.users.rows.size).toBe(1);
    const [saved] = app.users.rows.values();
    expect(saved).toMatchObject({ authProvider: "google", role: "user", password: null });
    expect(tokens.verifyJwtTokens(second.accessToken, "access")).toMatchObject({ id: saved.id });
  });

  it("rejects an unverified Google email", async () => {
    const app = build(new InMemoryUsers());
    app.google.verifyToken.mockResolvedValue({ ...profile, emailVerified: false });
    await expect(
      app.googleAuth.execute({ provider: "google", token: "t" }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(app.users.rows.size).toBe(0);
  });
});
