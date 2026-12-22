// Local suggestions only. Never query a provider to populate the menu.
const catalog = new Map<string, [string, ...string[]]>([
  ['deepseek', ['DeepSeek', 'deepseek-flash', 'deepseek-v4-pro']],
  ['openai', ['OpenAI', 'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna']],
  ['anthropic', ['Anthropic Claude', 'claude-opus-5-5', 'claude-sonnet-5-5']],
  ['google', ['Google Gemini', 'gemini-4-carbon', 'gemini-4-neon']],
  ['qwen', ['Qwen', 'qwen4-max']],
  ['glm', ['GLM', 'glm-5.4']],
  ['kimi', ['Kimi', 'kimi-k3.1-pro']],
  ['minimax', ['MiniMax', 'MiniMax-M4']],
  ['openrouter', ['OpenRouter']],
  ['ollama', ['Ollama']],
  ['vllm', ['vLLM']],
]);

export const providerName = (id: string) => catalog.get(id)?.[0] ?? id;
export const suggestedModels = (id: string) => catalog.get(id)?.slice(1) ?? [];
