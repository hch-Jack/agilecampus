"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth, unstable_update } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { convertGuestToFormal, guestCookieName } from "@/lib/guest";

export type GuestConvertState =
  | { ok: true; email: string }
  | { error: string }
  | null;

const convertSchema = z
  .object({
    name: z.string().trim().min(1, "请填写用户名").max(24, "用户名最长 24 位"),
    identity: z.enum(["teacher", "student"], "请选择身份"),
    email: z.email("邮箱格式不正确"),
    password: z.string().min(8, "密码至少 8 位").max(64, "密码最长 64 位"),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "两次输入的密码不一致",
    path: ["confirmPassword"],
  });

/**
 * 体验账号转正式账号：补全邮箱/密码/用户名/身份后保留全部体验数据；
 * 同一 users.id 转为正式账号，之后可直接用邮箱密码登录。
 */
export async function convertGuestToFormalAction(
  _prev: GuestConvertState,
  formData: FormData,
): Promise<GuestConvertState> {
  const session = await auth();
  if (!session?.user) return { error: "请先登录" };
  if (!session.user.isGuest) return { error: "当前账号已经是正式账号" };

  const parsed = convertSchema.safeParse({
    name: formData.get("name") ?? "",
    identity: formData.get("identity") ?? "",
    email: formData.get("email") ?? "",
    password: formData.get("password") ?? "",
    confirmPassword: formData.get("confirmPassword") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  try {
    const updated = await convertGuestToFormal(session.user.id, {
      name: parsed.data.name,
      identity: parsed.data.identity,
      email: parsed.data.email,
      password: parsed.data.password,
    });

    const store = await cookies();
    store.delete(guestCookieName());

    // 重签 JWT：清掉 guestExpiresAt，顶栏立即不再显示体验倒计时
    try {
      await unstable_update({
        user: {
          name: updated.name,
          email: updated.email,
          guestExpiresAt: null,
          isGuest: false,
        },
      });
    } catch (e) {
      console.error("[guest convert] session update failed", e);
    }
    revalidatePath("/", "layout");
    return { ok: true, email: updated.email };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    console.error("[guest convert] failed", e);
    return { error: "转换失败，请稍后重试" };
  }
}
