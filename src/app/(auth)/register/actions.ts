"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { createUser } from "@/lib/user";
import { seedOnboardingSampleContent } from "@/lib/onboarding";
import { AppError } from "@/lib/errors";

const registerSchema = z.object({
  // 用户名全局唯一（私信按用户名找人），trim 后交由 createUser 查重
  name: z.string().trim().min(1, "请填写用户名").max(24, "用户名最长 24 位"),
  // 只提供导师 / 学生：admin 是团队内权限，注册时不可自取
  identity: z.enum(["teacher", "student"], "请选择身份"),
  email: z.email("邮箱格式不正确"),
  password: z.string().min(8, "密码至少 8 位").max(64, "密码最长 64 位"),
});

export type FormState = { error: string } | null;

export async function registerAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = registerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  try {
    const user = await createUser(parsed.data);
    // 新账号预置示例团队/项目/任务/附件，供新手教程逐项演示；
    // 失败不阻断注册（账号已创建成功，用户仍可正常登录）。
    try {
      await seedOnboardingSampleContent(user.id);
    } catch (e) {
      console.error("seed onboarding sample content failed", e);
    }
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  redirect("/login?registered=1");
}
