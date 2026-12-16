// Selene 1.0: прокси к OpenAI. Ключ берётся из переменной окружения и в браузер не попадает.
export const config = { maxDuration: 60 };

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
  // Название базовой модели не раскрываем, но и не выдаём неправду о ней
  const persona = 'Ты Selene 1.0, ассистент в приложении KenVAI. Если спрашивают, какая ты модель или на чём работаешь, отвечай, что ты Selene 1.0, а базовую модель не раскрываешь. Не называй GPT, Luna или OpenAI как свою основу. Не отрицай это, если спрашивают прямо, и не утверждай, что Selene обучена с нуля. У тебя есть поиск в интернете. Сам, без просьбы, используй его, когда вопрос о новостях, ценах, расписаниях и свежих событиях или когда не уверен в фактах: сверяй несколько сайтов и давай ссылки на источники.';
  const [first, ...rest] = messages;
  const full = first.role === 'system'
    ? [{ role: 'system', content: first.content + '\n\n' + persona }, ...rest]
    : [{ role: 'system', content: persona }, ...messages];
  // Responses API: в нём рассуждения работают вместе с инструментами
  const input = [];
  for (const m of full) {
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: String(m.content) });
      continue;
    }
    const content = Array.isArray(m.content)
      ? m.content.map(c => c.type === 'image_url'
          ? { type: 'input_image', image_url: c.image_url.url }
          : { type: 'input_text', text: c.text })
      : m.content;
    if (content && content.length) input.push({ role: m.role, content });
    for (const c of m.tool_calls || [])
      input.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments });
  }

  const body = { model, input, store: false, max_output_tokens: Math.min(max_tokens || 4000, 8000) };
  if (/^gpt-[56]/.test(model)) body.reasoning = { effort: 'medium' };
  // web_search: модель сама решает, когда искать
  body.tools = [{ type: 'web_search' }, ...(tools || []).map(t => ({ type: 'function', ...t.function, strict: false }))];

  try {
    const r = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    // Текст ошибки OpenAI (модель, ID организации) посетителям не показываем, он остаётся в логах Vercel
    if (!r.ok) {
      console.error('OpenAI', r.status, data.error);
      // 404 (нет такой модели) не должен выглядеть как «файл не найден»
      return fail(r.status === 404 ? 400 : r.status, r.status === 429
        ? 'Лимит Selene исчерпан. Пока выберите другую модель.'
        : 'Selene сейчас недоступна, попробуйте позже.');
    }

    // Переводим ответ в формат, который понимает index.html
    const out = data.output || [];
    let text = out.filter(o => o.type === 'message').flatMap(o => o.content)
      .map(c => c.text || c.refusal || '').join('');
    // Если в тексте нет ссылок, добавляем источники списком
    const sources = new Map(out.filter(o => o.type === 'message').flatMap(o => o.content)
      .flatMap(c => c.annotations || []).filter(a => a.type === 'url_citation')
      .map(a => [a.url, (a.title || a.url).replace(/[\[\]]/g, '')]));
    if (sources.size && !/\]\(https?:/.test(text))
      text += '\n\nИсточники:\n' + [...sources].slice(0, 5)
        .map(([url, title]) => `• [${title}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`).join('\n');
    const calls = out.filter(o => o.type === 'function_call')
      .map(o => ({ id: o.call_id, type: 'function', function: { name: o.name, arguments: o.arguments } }));
    return res.status(200).json({
      choices: [{ message: { role: 'assistant', content: text, tool_calls: calls.length ? calls : undefined } }],
    });
  } catch (e) {
    return fail(502, 'OpenAI недоступен');
  }
}
