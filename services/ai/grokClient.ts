import {
  DEFAULT_GROK_MODEL,
  DEFAULT_GROQ_MODEL,
  GROK_API_URL,
  GROQ_API_URL,
} from '../../types/constants.js';

export interface GrokToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface GrokMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: GrokToolCall[];
  tool_call_id?: string;
  reasoning?: string;
}

export interface GrokToolFunction {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

export interface GrokChatCompletionRequest {
  model?: string;
  messages: GrokMessage[];
  tools?: GrokToolFunction[];
  temperature?: number;
}

export interface GrokChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: 'assistant';
      content?: string | null;
      reasoning?: string;
      tool_calls?: GrokToolCall[];
    };
    finish_reason: string;
  }>;
}

type AiProvider = 'groq' | 'xai';

function getGrokProvider(): { apiKey: string; provider: AiProvider } | null {
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (groqKey) return { apiKey: groqKey, provider: 'groq' };
  const xaiKey = (process.env.GROK_API_KEY || process.env.XAI_API_KEY || '').trim();
  if (xaiKey) return { apiKey: xaiKey, provider: 'xai' };
  return null;
}

export function getGrokApiKey(): string | null {
  return getGrokProvider()?.apiKey ?? null;
}

export function isGrokConfigured(): boolean {
  const key = getGrokApiKey();
  return Boolean(key && key.length > 5);
}

export async function callGrokChat(
  request: GrokChatCompletionRequest
): Promise<GrokChatCompletionResponse> {
  const providerConfig = getGrokProvider();
  if (!providerConfig || !isGrokConfigured()) {
    throw new Error('Valid AI API key is not configured');
  }
  const { apiKey, provider } = providerConfig;

  const isGroq = provider === 'groq';
  const endpoint = isGroq
    ? process.env.GROQ_API_URL || GROQ_API_URL
    : process.env.GROK_API_URL || GROK_API_URL;

  const model =
    request.model ||
    (isGroq ? process.env.GROQ_MODEL : process.env.GROK_MODEL) ||
    (isGroq ? DEFAULT_GROQ_MODEL : DEFAULT_GROK_MODEL);

  const payload: Record<string, any> = {
    model,
    messages: request.messages,
    temperature: request.temperature ?? 0.2,
  };

  if (request.tools && request.tools.length > 0) {
    payload.tools = request.tools;
    payload.tool_choice = 'auto';
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`AI API error (${response.status}): ${errorText}`);
  }

  return (await response.json()) as GrokChatCompletionResponse;
}
