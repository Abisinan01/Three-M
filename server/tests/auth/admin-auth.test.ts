import { AdminAuthUseCase } from "@application/use_cases/admin/auth/admin-auth.usecase";
import { AdminAuthVerifyOtpUseCase } from "@application/use_cases/admin/auth/admin-auth-verify-otp.usecase";
import { AdminLogoutUseCase } from "@application/use_cases/admin/auth/admin-logout.usecase";
import { AdminRefreshTokenUseCase } from "@application/use_cases/admin/auth/admin-refresh-token.usecase";
import { AdminResendOtpUseCase } from "@application/use_cases/admin/auth/admin-resend-otp-usecase";
import { JwtProvider } from "@infrastructure/providers/jwt/jwt.provider";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeRedis } from "../helpers/fake-redis";
import { ADMIN_ID, adminRepository, fakeEmail, fakeHashing, USER_ID } from "../helpers/fixtures";

const EMAIL = "admin@example.com";
const credentials = { adminCode: "ADM001", email: EMAIL, password: "password" };
const tokens = new JwtProvider();

describe("admin login", () => {
  let email: ReturnType<typeof fakeEmail>;
  let login: AdminAuthUseCase;
  const verify = new AdminAuthVerifyOtpUseCase(adminRepository(), tokens);
  const refresh = new AdminRefreshTokenUseCase(tokens, adminRepository());

  beforeEach(() => {
    email = fakeEmail();
    login = new AdminAuthUseCase(adminRepository(), fakeHashing, email);
  });

  const logIn = async () => {
    await login.execute(credentials);
    return verify.execute({ email: EMAIL, otp: email.codes.get(EMAIL) as string });
  };

  it("emails a code, then issues tokens with the admin role", async () => {
    const session = await logIn();
    expect(tokens.verifyJwtTokens(session.accessToken, "access")).toMatchObject({
      id: ADMIN_ID,
      role: "admin",
    });
  });

  it.each([
    ["an unknown admin code", { adminCode: "ADM999" }, 404],
    ["a wrong password", { password: "nope" }, 400],
  ])("rejects %s without emailing a code", async (_name, input, statusCode) => {
    await expect(login.execute({ ...credentials, ...input })).rejects.toMatchObject({ statusCode });
    expect(email.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("accepts each code only once", async () => {
    await logIn();
    await expect(
      verify.execute({ email: EMAIL, otp: email.codes.get(EMAIL) as string }),
    ).rejects.toThrow("OTP expired");
  });

  it("does not resend a code within 30 seconds", async () => {
    await login.execute(credentials);
    const resend = new AdminResendOtpUseCase(adminRepository(), email);
    await expect(resend.execute({ email: EMAIL })).rejects.toMatchObject({ statusCode: 429 });
  });

  it("refreshes the admin's session until logout", async () => {
    const { refreshToken } = await logIn();
    const { accessToken } = await refresh.execute({ refreshToken });
    expect(tokens.verifyJwtTokens(accessToken, "access")).toMatchObject({ role: "admin" });

    await new AdminLogoutUseCase().execute({ id: ADMIN_ID });
    await expect(refresh.execute({ refreshToken })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("does not turn a user's refresh token into an admin session", async () => {
    const refreshToken = tokens.generateRefreshToken({ id: USER_ID, email: "user@example.com" });
    await fakeRedis.hset(`refresh_token:${USER_ID}`, "refreshToken", refreshToken);
    await expect(refresh.execute({ refreshToken })).rejects.toMatchObject({ statusCode: 404 });
  });
});
