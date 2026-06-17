import { messages, t } from "../config/messages";
import { sanitizeTelegramHtml, stripThinkingTags } from "../util/html";
import { Semaphore } from "../util/semaphore";
import type { Language } from "./preferences.service";
import type { LlmService, PersonaContext } from "./llm.service";
import type { ChatMessage } from "./conversation.service";
import {
  LANG_INSTRUCTION,
  LENGTH_INSTRUCTION,
  MAX_CONTENT_CHARS,
  TOKENS,
  systemPromptFor,
  userInstructionFor,
} from "./llm.service";

const localLlmSemaphore = new Semaphore(
  parseInt(process.env["LLM_CONCURRENCY"] ?? "", 10) || 1,
);

// budget_tokens: 0 disables chain-of-thought for Qwen3 and similar models on llama-server.
// Not set by default — thinking tags are stripped post-hoc by stripThinkingTags instead.
const thinkingBudget = parseInt(process.env["LLM_THINKING_BUDGET"] ?? "", 10);
const thinkingDisabled = !isNaN(thinkingBudget) && thinkingBudget === 0;
const thinkingParams = isNaN(thinkingBudget) ? {} : { budget_tokens: thinkingBudget };

interface OpenAIResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

export class LocalLlmService implements LlmService {
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(baseUrl: string, model: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.model = model;
  }

  private async callModel(
    content: string,
    contextType: PersonaContext,
    language: Language,
    history: ChatMessage[] = [],
  ): Promise<string> {
    const systemPart = systemPromptFor(contextType) + LANG_INSTRUCTION[language] + LENGTH_INSTRUCTION;
    const instruction = userInstructionFor(contextType);

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        // max_tokens передаём только когда thinking отключён: при включённом thinking
        // лимит съедает бюджет на <think>-блок и оставляет пустой content.
        ...(thinkingDisabled ? { max_tokens: TOKENS[contextType] } : {}),
        ...thinkingParams,
        messages: [
          { role: "system", content: systemPart },
          ...history.map((m) => ({ role: m.role, content: m.content })),
          { role: "user", content: `${instruction}\n\n---\n${content}` },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`local_llm_http_${response.status}`);
    }

    const data = (await response.json()) as OpenAIResponse;
    const raw = data.choices?.[0]?.message?.content;
    const text = raw ? stripThinkingTags(raw).trim() : undefined;
    if (!text) throw new Error("empty_completion");
    return sanitizeTelegramHtml(text);
  }

  async wrapInPersona(
    content: string,
    contextType: PersonaContext,
    language: Language = "ru",
    history: ChatMessage[] = [],
  ): Promise<string> {
    const truncated =
      content.length > MAX_CONTENT_CHARS
        ? content.slice(0, MAX_CONTENT_CHARS) + "\n[…усечено…]"
        : content;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await localLlmSemaphore.run(() =>
          this.callModel(truncated, contextType, language, history),
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : "unknown";
        console.error(`[LocalLlmService] error (${contextType}, attempt ${attempt + 1}):`, reason);

        if (contextType === "error") return t(messages.llm.fallback_error, language);

        if (reason !== "empty_completion") throw new Error("llm_unavailable");
        // empty_completion: повторяем попытку; после второй — возвращаем fallback
      }
    }

    return t(messages.llm.fallback_error, language);
  }
}
