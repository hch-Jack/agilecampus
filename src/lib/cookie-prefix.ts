import { createHash } from "node:crypto";

/**
 * 同一台机器上可能同时跑标准版与 hw 版（不同端口、甚至不同数据库）。
 * Cookie 不按端口隔离：两个应用若都用默认 cookie 名，后登录的会覆盖先登录的，
 * 两边的 AUTH_SECRET 又不相同，于是表现为「不能同时登录同一个账号」。
 * 这里按部署环境派生一个稳定前缀，让两套部署各用自己的 cookie。
 */
export const AUTH_COOKIE_PREFIX = `ac-${createHash("sha256")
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
