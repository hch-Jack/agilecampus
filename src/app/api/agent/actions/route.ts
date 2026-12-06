import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateBearer, mapAgentError, unauthorized } from "@/lib/agent-auth";
import { listPlatformActions, runPlatformAction } from "@/lib/agent/platform-actions";

export async function GET(req: Request) {
  const userId = await authenticateBearer(req);
  if (!userId) return unauthorized();
  return NextResponse.json({ actions: listPlatformActions() });
}

const bodySchema = z.object({
  action: z.string().min(1),
  input: z.unknown().optional(),
});

export async function POST(req: Request) {
  const userId = await authenticateBearer(req);
  if (!userId) return unauthorized();

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "请求格式无效" }, { status: 400 });
  }

  try {
    const data = await runPlatformAction(userId, parsed.data.action, parsed.data.input);
    return NextResponse.json({ ok: true, action: parsed.data.action, data });
  } catch (e) {
    return mapAgentError(e, "[POST /api/agent/actions]");
  }
}