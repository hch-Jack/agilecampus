import { describe, it, expect, beforeEach } from "vitest";
import { MockLanguageModelV2 } from "ai/test";
import { createUser } from "@/lib/user";
import { createGuestAccount } from "@/lib/guest";
import {
  GUEST_AI_MESSAGE_LIMIT,
  GUEST_AI_QUOTA_EXHAUSTED_MESSAGE,
  reserveGuestAiMessageSlot,
} from "@/lib/guest-quota";
import { runAgentTurn } from "@/lib/agent/orchestrator";
import { listPersonalChatHistory } from "@/lib/agent/conversation";
import { resetDb } from "./helpers";

const USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };

function textModel(text: string, onCall?: () => void) {
  return new MockLanguageModelV2({
    doGenerate: async () => {
      onCall?.();
      return {
        finishReason: "stop",
        usage: USAGE,
        content: [{ type: "text", text }],
        warnings: [],
      };
    },
  });
}

describe("体验账号 AI 助手消息额度", () => {
  beforeEach(resetDb);

  it("体验用户最多发送 6 条消息，第 7 条提示额度已耗尽", async () => {
    const guest = await createGuestAccount();
    let modelCalls = 0;

    for (let i = 1; i <= GUEST_AI_MESSAGE_LIMIT; i++) {
      const result = await runAgentTurn({
        actorId: guest.id,
        userText: `第 ${i} 条消息`,
        scope: { kind: "personal" },
        model: textModel(`回复 ${i}`, () => {
          modelCalls += 1;
        }),
      });
      expect(result.text).toBe(`回复 ${i}`);
    }
    expect(modelCalls).toBe(GUEST_AI_MESSAGE_LIMIT);

    await expect(
      runAgentTurn({
        actorId: guest.id,
        userText: "第 7 条消息",
        scope: { kind: "personal" },
        model: textModel("不应调用", () => {
          modelCalls += 1;
        }),
      }),
    ).rejects.toThrow(GUEST_AI_QUOTA_EXHAUSTED_MESSAGE);
    expect(modelCalls).toBe(GUEST_AI_MESSAGE_LIMIT);

    const history = await listPersonalChatHistory(guest.id);
    expect(history.filter((m) => m.role === "user")).toHaveLength(GUEST_AI_MESSAGE_LIMIT);
  });

  it("正式账号不受 6 次额度限制", async () => {
    const user = await createUser({
      email: "formal-ai@example.com",
      password: "password123",
      name: "formal_ai",
    });
    for (let i = 1; i <= GUEST_AI_MESSAGE_LIMIT + 1; i++) {
      await expect(
        runAgentTurn({
          actorId: user.id,
          userText: `正式消息 ${i}`,
          scope: { kind: "personal" },
          model: textModel(`回复 ${i}`),
        }),
      ).resolves.toBeTruthy();
    }
  });

  it("并发预占只放行剩余名额", async () => {
    const guest = await createGuestAccount();
    // 先用掉 5 次额度（消息落库）
    for (let i = 1; i <= GUEST_AI_MESSAGE_LIMIT - 1; i++) {
      await runAgentTurn({
        actorId: guest.id,
        userText: `历史 ${i}`,
        scope: { kind: "personal" },
        model: textModel(`回复 ${i}`),
      });
    }
    const release = await reserveGuestAiMessageSlot(guest.id);
    try {
      await expect(reserveGuestAiMessageSlot(guest.id)).rejects.toThrow(
        GUEST_AI_QUOTA_EXHAUSTED_MESSAGE,
      );
    } finally {
      release();
    }
    // 释放未落库的预占后，最后 1 个名额重新可用
    const releaseAgain = await reserveGuestAiMessageSlot(guest.id);
    releaseAgain();
  });
});
