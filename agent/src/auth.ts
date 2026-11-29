// JWT 签发与校验（HS256）。
import { SignJWT, jwtVerify } from "jose";
import { config } from "./config.ts";

const secret = new TextEncoder().encode(config.jwtSecret);

// 签发 token：subject 存 userId，7 天过期。
export function signToken(userId: string, email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret);
}

// 校验 token，返回 userId；无效则抛错。
export async function verifyToken(token: string): Promise<string> {
  const { payload } = await jwtVerify(token, secret);
  return payload.sub as string;
}
