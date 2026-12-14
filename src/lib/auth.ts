import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { verifyPassword } from "./password";
import { loginWithFeishuCode } from "@/lib/user";
import { AUTH_COOKIE_PREFIX } from "@/lib/cookie-prefix";
import { getActiveGuestByToken } from "@/lib/guest";

const credentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth({
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  cookies: {
    sessionToken: { name: `${AUTH_COOKIE_PREFIX}.session-token` },
    callbackUrl: { name: `${AUTH_COOKIE_PREFIX}.callback-url` },
    csrfToken: { name: `${AUTH_COOKIE_PREFIX}.csrf-token` },
    pkceCodeVerifier: { name: `${AUTH_COOKIE_PREFIX}.pkce.code-verifier` },
    state: { name: `${AUTH_COOKIE_PREFIX}.state` },
    nonce: { name: `${AUTH_COOKIE_PREFIX}.nonce` },
  },
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      authorize: async (credentials) => {
        const parsed = credentialsSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const email = parsed.data.email.toLowerCase();
        const [user] = await db
          .select()
          .from(users)
          .where(eq(users.email, email));
        if (!user) return null;

        const ok = await verifyPassword(parsed.data.password, user.passwordHash);
        if (!ok) return null;

        return { id: user.id, email: user.email, name: user.name };
      },
    }),
    Credentials({
      id: "feishu",
      credentials: { code: {} },
      authorize: async (credentials) => {
        const code = credentials?.code;
        if (typeof code !== "string" || !code) return null;
        try {
          const user = await loginWithFeishuCode(code);
          return { id: user.id, email: user.email, name: user.name };
        } catch {
          return null;
        }
      },
    }),
    Credentials({
      id: "guest",
      credentials: { token: {} },
      authorize: async (credentials) => {
        const token = typeof credentials?.token === "string" ? credentials.token : "";
        if (!token) return null;
        const guest = await getActiveGuestByToken(token);
        if (!guest) return null;
        return {
          id: guest.id,
          email: guest.email,
          name: guest.name,
          guestExpiresAt: guest.expiresAt.getTime(),
        };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id;
        const guestExpiresAt = (user as { guestExpiresAt?: number | null }).guestExpiresAt;
        if (typeof guestExpiresAt === "number") token.guestExpiresAt = guestExpiresAt;
        else delete token.guestExpiresAt;
      }
      // 改用户名后 unstable_update({ user: { name } }) 会带着 trigger=update 重签 JWT，
      // 不把新昵称并进 token 的话，顶栏的 session.user.name 会一直停在登录时的旧值。
      // 体验账号转正式账号时通过 guestExpiresAt: null 清掉体验到期时间。
      if (trigger === "update" && session?.user) {
        if (typeof session.user.name === "string") token.name = session.user.name;
        if (typeof session.user.email === "string") token.email = session.user.email;
        if (Object.prototype.hasOwnProperty.call(session.user, "guestExpiresAt")) {
          const guestExpiresAt = (session.user as { guestExpiresAt?: number | null })
            .guestExpiresAt;
          if (typeof guestExpiresAt === "number") token.guestExpiresAt = guestExpiresAt;
          else delete token.guestExpiresAt;
        }
      }
      // 体验账号到点即失效：返回 null 会让 Auth.js 清掉会话 cookie。
      if (typeof token.guestExpiresAt === "number" && Date.now() >= token.guestExpiresAt) {
        return null;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        const guestExpiresAt =
          typeof token.guestExpiresAt === "number" ? token.guestExpiresAt : null;
        session.user.guestExpiresAt = guestExpiresAt;
        session.user.isGuest = guestExpiresAt !== null;
      }
      return session;
    },
  },
});
