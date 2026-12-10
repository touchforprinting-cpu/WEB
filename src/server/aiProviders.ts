export type AiEngineId = 'gemini' | 'chatgpt' | 'claude' | 'deepseek';

export interface EngineResearchOutput {
  engine: AiEngineId;
  label: string;
  text: string;
}

export function getConfiguredEngines(): AiEngineId[] {
  const engines: AiEngineId[] = [];
  if (process.env.GEMINI_API_KEY) engines.push('gemini');
  if (process.env.OPENAI_API_KEY) engines.push('chatgpt');
  if (process.env.ANTHROPIC_API_KEY) engines.push('claude');
  if (process.env.DEEPSEEK_API_KEY) engines.push('deepseek');
  return engines;
}

async function queryOpenAiCompatible(params: {
  url: string;
  apiKey: string;
  model: string;
  prompt: string;
  engine: AiEngineId;
  label: string;
}): Promise<EngineResearchOutput | null> {
  try {
    const res = await fetch(params.url, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          {
            role: 'system',
            content:
              'You are a Maritime Intelligence Analyst. Only report factual shipping company/vessel details and real publicly known corporate emails. Never fabricate personal emails.',
          },
          { role: 'user', content: params.prompt },
        ],
        temperature: 0.1,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) return null;
    return { engine: params.engine, label: params.label, text };
  } catch {
    return null;
  }
}

async function queryAnthropicClaude(prompt: string): Promise<EngineResearchOutput | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-3-5-haiku-latest',
        max_tokens: 1400,
        system:
          'You are a Maritime Intelligence Analyst. Only report factual shipping company/vessel details and real publicly known corporate emails. Never fabricate personal emails.',
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = data.content
      ?.filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n')
      .trim();
    if (!text) return null;
    return { engine: 'claude', label: 'Claude', text };
  } catch {
    return null;
  }
}

export async function querySecondaryEngines(
  prompt: string,
  requestedEngines?: AiEngineId[]
): Promise<EngineResearchOutput[]> {
  const allow = (id: AiEngineId) =>
    !requestedEngines || requestedEngines.length === 0 || requestedEngines.includes(id);

  const tasks: Array<Promise<EngineResearchOutput | null>> = [];

  if (allow('chatgpt') && process.env.OPENAI_API_KEY) {
    tasks.push(
      queryOpenAiCompatible({
        url: 'https://api.openai.com/v1/chat/completions',
        apiKey: process.env.OPENAI_API_KEY,
        model: 'gpt-4o-mini',
        prompt,
        engine: 'chatgpt',
        label: 'ChatGPT',
      })
    );
  }

  if (allow('claude') && process.env.ANTHROPIC_API_KEY) {
    tasks.push(queryAnthropicClaude(prompt));
  }

  if (allow('deepseek') && process.env.DEEPSEEK_API_KEY) {
    tasks.push(
      queryOpenAiCompatible({
        url: 'https://api.deepseek.com/chat/completions',
        apiKey: process.env.DEEPSEEK_API_KEY,
        model: 'deepseek-chat',
        prompt,
        engine: 'deepseek',
        label: 'DeepSeek',
      })
    );
  }

  if (tasks.length === 0) return [];
  const settled = await Promise.all(tasks);
  return settled.filter((r): r is EngineResearchOutput => Boolean(r));
}
