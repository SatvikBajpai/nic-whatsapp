const {
  WHATSAPP_ACCESS_TOKEN,
  PHONE_NUMBER_ID,
  VERIFY_TOKEN = 'mospi_nic_bot_2026',
  PORT = '3000',
} = Bun.env;

const NIC_API_URL = 'https://nicfinder.mospi.gov.in/api/query';
const WA_API = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;

// ─── Language config ───────────────────────────────────────
const LANGUAGES = {
  '1': {
    name: 'English',
    prompt: 'Describe your economic activity.',
    results: 'Results for',
    translated: 'Translated',
    noResults: 'No NIC codes found. Try describing your activity differently.',
    error: 'Sorry, there was an error. Please try again.',
    searchAgain: 'Type another activity to search again, or type *lang* to change language.',
  },
  '2': {
    name: 'हिन्दी',
    prompt: 'अपनी आर्थिक गतिविधि का वर्णन करें।',
    results: 'परिणाम',
    translated: 'अनुवाद',
    noResults: 'कोई NIC कोड नहीं मिला। अपनी गतिविधि को अलग तरीके से लिखें।',
    error: 'क्षमा करें, कोई त्रुटि हुई। कृपया पुनः प्रयास करें।',
    searchAgain: 'दोबारा खोजने के लिए कोई और गतिविधि लिखें, या भाषा बदलने के लिए *lang* लिखें।',
  },
} as const;

// ─── Session store (language per user) ─────────────────────
const userLang = new Map<string, string>();

const LANG_MENU =
  `*NIC Code Finder*\n` +
  `_Ministry of Statistics & Programme Implementation_\n` +
  `━━━━━━━━━━━━━━━━━━━━━\n\n` +
  `Choose your language / अपनी भाषा चुनें:\n\n` +
  `*1.* English\n` +
  `*2.* हिन्दी\n\n` +
  `_Reply with 1 or 2._`;

// ─── Bun HTTP Server ───────────────────────────────────────
Bun.serve({
  port: Number(PORT),
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === '/' && req.method === 'GET') {
      return new Response('NIC Code WhatsApp Bot is running');
    }

    if (url.pathname === '/webhook' && req.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');

      if (mode === 'subscribe' && token === VERIFY_TOKEN) {
        console.log('Webhook verified');
        return new Response(challenge, { status: 200 });
      }
      return new Response('Forbidden', { status: 403 });
    }

    if (url.pathname === '/webhook' && req.method === 'POST') {
      const body = await req.json();
      processWebhook(body).catch((err) =>
        console.error('Error processing message:', err.message)
      );
      return new Response(null, { status: 200 });
    }

    return new Response('Not Found', { status: 404 });
  },
});

console.log(`Server running on port ${PORT}`);

// ─── Process incoming webhook ──────────────────────────────
async function processWebhook(body: any) {
  const value = body.entry?.[0]?.changes?.[0]?.value;
  if (!value?.messages) return;

  const message = value.messages[0];
  const from = message.from;

  if (message.type === 'text') {
    await handleTextMessage(from, message.text.body.trim());
  } else {
    await sendText(from, 'Please send a text message.');
  }
}

// ─── Handle user text ──────────────────────────────────────
async function handleTextMessage(to: string, text: string) {
  const lower = text.toLowerCase();

  // Greeting or lang command → show language menu
  if (['hi', 'hello', 'hey', 'namaste', 'start', 'hii', 'hiii', 'lang'].includes(lower)) {
    userLang.delete(to);
    return sendText(to, LANG_MENU);
  }

  // No language set → expect 1 or 2
  if (!userLang.has(to)) {
    if (text === '1' || text === '2') {
      userLang.set(to, text);
      const lang = LANGUAGES[text];
      return sendText(to, `*${lang.name}*\n\n${lang.prompt}`);
    }
    return sendText(to, LANG_MENU);
  }

  // Language set → search
  if (text.length < 2) {
    const lang = LANGUAGES[userLang.get(to) as keyof typeof LANGUAGES];
    return sendText(to, lang.prompt);
  }

  await searchAndReply(to, text);
}

// ─── Search NIC API and reply ──────────────────────────────
async function searchAndReply(to: string, query: string) {
  const langKey = (userLang.get(to) || '1') as keyof typeof LANGUAGES;
  const lang = LANGUAGES[langKey];

  try {
    const res = await fetch(NIC_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: query,
        top_k: 5,
        rerank: true,
        use_nic_2025: true,
      }),
      signal: AbortSignal.timeout(10000),
      // @ts-ignore — NIC API uses a self-signed certificate
      tls: { rejectUnauthorized: false },
    });

    const data: any = await res.json();
    const { results, translated_query } = data;

    if (!results || results.length === 0) {
      return sendText(to, lang.noResults);
    }

    let msg = `*${lang.results}: "${query}"*\n`;
    if (translated_query && translated_query.toLowerCase() !== query.toLowerCase()) {
      msg += `_${lang.translated}: ${translated_query}_\n`;
    }
    msg += `━━━━━━━━━━━━━━━━━━━━━\n\n`;

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const pct = Math.round(r.score * 100);
      msg += `*${i + 1}.* \`${r.nic_code}\`\n`;
      msg += `${r.nic_title}\n`;
      msg += `_${pct}% match_\n\n`;
    }

    msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `_${lang.searchAgain}_`;

    await sendText(to, msg);
  } catch (err: any) {
    console.error('NIC API error:', err.message);
    await sendText(to, lang.error);
  }
}

// ─── Send text message ─────────────────────────────────────
async function sendText(to: string, body: string) {
  try {
    const res = await fetch(WA_API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { preview_url: false, body },
      }),
    });
    const data: any = await res.json();
    if (data.error) {
      console.error('WhatsApp API error:', JSON.stringify(data.error));
    }
  } catch (err: any) {
    console.error('WhatsApp send error:', err.message);
  }
}
