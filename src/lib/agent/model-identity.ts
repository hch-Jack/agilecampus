/**
 * 告诉助手「自己底层是什么模型」。
 *
 * 标准版与 hw 版共用同一份系统提示词，过去两边都不提模型名，问起来模型只能猜，
 * 于是容易出现「我是 GPT」「我是 Claude」之类的错误自述。这里按部署实际配置的
 * 环境变量给出身份，两版各自回答正确。
 */
export type ModelIdentity = { provider: string; model: string };

export function getModelIdentity(): ModelIdentity {
  // hw 版使用华为云 MaaS（盘古）；标准版使用 DeepSeek。
  // 先看 hw 专属环境变量，避免两套变量同时存在时误判。
  if (
    process.env.HUAWEI_MAAS_API_KEY ||
    process.env.HUAWEI_MAAS_BASE_URL ||
    process.env.HUAWEI_MAAS_MODEL
  ) {
    return {
      provider: "华为云 MaaS（盘古）",
      model: process.env.HUAWEI_MAAS_MODEL ?? "openpangu-2.1-pro",
    };
  }
  return {
    provider: "DeepSeek",
    model: process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash",
  };
}

export function modelIdentityPrompt(): string {
  const { provider, model } = getModelIdentity();
  return `## 你的底层模型
你由 ${provider} 的 ${model} 提供推理。用户问「你是什么模型」「底层模型是什么」时，如实说明这一点；
不要自称 GPT、Claude 或其他厂商的模型，也不要猜测或编造版本号。`;
}
