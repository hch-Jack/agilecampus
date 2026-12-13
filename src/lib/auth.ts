import { createHash } from "node:crypto";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { verifyPassword } from "./password";
import { loginWithFeishuCode } from "@/lib/user";

/**
 * 同一台机器上可能同时跑标准版与 hw 版（不同端口、甚至不同数据库）。
 * Cookie 不按端口隔离：两个应用若都叫 `authjs.session-token`，后登录的会覆盖先登录的，
 * 两边的 AUTH_SECRET 又不相同，于是表现为「不能同时登录同一个账号」。
 * 这里按部署环境派生一个稳定后缀，让两套部署各用自己的 cookie。
 */
const COOKIE_PREFIX = `ac-${createHash("sha256")
  .update(
    [
      process.env.AUTH_COOKIE_SUFFIX?.trim() ?? "",
      process.env.AUTH_SECRET ?? "",
      process.env.AGILECAMPUS_URL ?? "",
      process.env.DATABASE_URL ?? "",
      process.env.PORT ?? "",
    ].join("|"),
  )
  .digest("hex")
  .slice(0, 10)}`;

const credentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth({
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  cookies: {
    sessionToken: { name: `${COOKIE_PREFIX}.session-token` },
    callbackUrl: { name: `${COOKIE_PREFIX}.callback-url` },
    csrfToken: { name: `${COOKIE_PREFIX}.csrf-token` },
    pkceCodeVerifier: { name: `${COOKIE_PREFIX}.pkce.code-verifier` },
    state: { name: `${COOKIE_PREFIX}.state` },
    nonce: { name: `${COOKIE_PREFIX}.nonce` },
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
  ],
  callbacks: {
    jwt({ token, user, trigger, session }) {
      if (user) token.id = user.id;
      // 改用户名后 unstable_update({ user: { name } }) 会带着 trigger=update 重签 JWT，
      // 不把新昵称并进 token 的话，顶栏的 session.user.name 会一直停在登录时的旧值
      if (trigger === "update" && session?.user) {
        if (typeof session.user.name === "string") token.name = session.user.name;
        if (typeof session.user.email === "string") token.email = session.user.email;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) session.user.id = token.id as string;
      return session;
    },
  },
});
