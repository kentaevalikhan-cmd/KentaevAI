// Selene 1.0: прокси к OpenAI. Ключ берётся из переменной окружения и в браузер не попадает.
export default async function handler(req, res) {
  const fail = (code, message) => res.status(code).json({ error: { message } });
  if (req.method !== 'POST') return fail(405, 'Только POST');

  // Не даём чужим сайтам пользоваться прокси из браузера
  const origin = req.headers.origin;
  if (!origin || origin.replace(/^https?:\/\//, '') !== req.headers.host) return fail(403, 'Запрещено');

  const key = process.env.OPENAI_API_KEY;
  if (!key) return fail(500, 'Не задан OPENAI_API_KEY');

  const { messages, tools, max_tokens } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) return fail(400, 'Нет сообщений');

  const model = process.env.OPENAI_MODEL || 'gpt-6-luna';
  const body = { model, messages, max_completion_tokens: Math.min(max_tokens || 4000, 8000) };
  if (tools && tools.length) {
    body.tools = tools;
    if (/^gpt-[56]/.test(model)) body.reasoning_effort = 'none';
  }

  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    // 404 от OpenAI (нет такой модели) не должен выглядеть как «файл не найден»
    return res.status(r.status === 404 ? 400 : r.status).json(data);
  } catch (e) {
    return fail(502, 'OpenAI недоступен');
  }
}
