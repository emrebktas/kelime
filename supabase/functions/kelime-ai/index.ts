// Kelime: yapay zekâ ile kart doldurma ve değerlendirme (Google Gemini, yedek: NVIDIA)
//
// Anahtarlar sadece burada, Supabase'in gizli değişkenlerinde (GEMINI_API_KEY, NVIDIA_API_KEY) durur;
// uygulamaya, depoya ya da APK'ya hiç inmez. Sadece giriş yapmış kullanıcılar çağırabilir.
//
// İstek:  POST { "words": ["abandon", "die Erfahrung"], "language": "en" }
// Cevap:  { "cards": [{ word, translation, sentence, synonyms, extra: { type, plural, forms } }] }

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const MODEL = Deno.env.get('NVIDIA_MODEL') ?? 'z-ai/glm-5.3-flash';
// Gemini görseli okuyamazsa denenen yedek görüntü modelleri (NVIDIA_VISION_MODEL gizli değişkeniyle başa başka model eklenebilir)
const VISION_MODELS = [...new Set([
  Deno.env.get('NVIDIA_VISION_MODEL') ?? '',
  'z-ai/glm-5.3-flash',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
].filter(Boolean))];
const FIGURE_PROMPT = `This image is the visual from an IELTS Academic Writing Task 1 question.
Transcribe it accurately for an examiner who cannot see it. Plain text, no tables, at most 350 words:
1. Type of visual, its title/subject, units and time period(s).
2. Every category/label and every data value you can read (write "approx." when estimated). If there are several charts, cover each one.
3. For a process or diagram: every stage in order. For maps: every feature and every change.
4. Key features an overview should mention: main trends, highest/lowest values, biggest changes, notable comparisons.
Describe only what is shown. Do not invent values you cannot read.`;
const DAILY_LIMIT = Number(Deno.env.get('AI_DAILY_LIMIT') ?? 300); // kişi başı, son 24 saatte kelime
const MAX_WORDS = 15; // tek istekte
const NVIDIA_RESERVE_MS = 35_000; // Gemini cevap vermezse NVIDIA'ya ayrılan süre

type ModelAnswer = { text: string; model: string };
type CallModel = (messages: ChatMessage[], maxTokens: number, timeoutMs: number, temperature?: number) => Promise<ModelAnswer | Response>;
type ChatMessage = { role: 'system' | 'user'; content: string };

const ALLOWED_ORIGINS = [
  'https://emrebktas.github.io', // web
  'https://localhost', // Android uygulaması (Capacitor)
  'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:5174', 'http://127.0.0.1:5174', // geliştirme
];

const LANG_NAMES: Record<string, string> = {
  en: 'İngilizce', de: 'Almanca', fr: 'Fransızca', es: 'İspanyolca', it: 'İtalyanca', nl: 'Felemenkçe',
  pt: 'Portekizce', ru: 'Rusça', ar: 'Arapça', ja: 'Japonca', zh: 'Çince', ko: 'Korece', tr: 'Türkçe',
};

const SYSTEM_PROMPT = `Sen bir dil öğretmenisin. Verilen kelimeler için kelime kartı verisi üretiyorsun.
Sadece geçerli JSON döndür, açıklama ya da kod bloğu ekleme:
{"cards":[{"word":"...","translation":"...","sentence":"...","synonyms":["..."],"type":"...","plural":"...","forms":"..."}]}

Kurallar:
- Her kelime için, verilen sırayla tam bir kart üret.
- word: sözlükteki temel hâl. Almanca isimleri artikeliyle yaz (der Hund, die Erfahrung, das Gebäude); dönüşlü fiillerde "sich" ekle. Yazım hatası varsa düzelt.
- translation: kısa, doğal Türkçe karşılık; birden çok anlam varsa en yaygın 1-3 tanesi virgülle.
- sentence: öğrenilen dilde, doğal, orta seviye tek bir cümle; kelime (ya da çekimli hâli) cümlede geçsin. Türkçe olmasın.
- synonyms: öğrenilen dilde 2-4 gerçek eş anlamlı; kelimenin kendisini yazma; gerçek eş anlamlı yoksa [].
- type: isim, fiil, sıfat, zarf, bağlaç, edat ya da kalıp.
- plural: sadece Almanca isimlerde (ör. "die Hunde").
- forms: sadece düzensiz fiillerde üç hâl (ör. "go – went – gone").
- Olmayan alanı hiç yazma.`;

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const coreWord = (w: string) => w.toLocaleLowerCase().replace(/^(der|die|das|the|to|a|an|sich)\s+/, '').trim();

/** Modelin çıktısını doğrular, temizler ve uygulamanın sınırlarına indirir. */
function cleanCard(raw: Record<string, unknown>) {
  const word = str(raw.word, 300);
  if (!word) return null;
  const core = coreWord(word);
  const seen = new Set<string>();
  const synonyms = (Array.isArray(raw.synonyms) ? raw.synonyms : [])
    .map((s) => str(s, 100))
    .filter((s) => {
      const k = s.toLocaleLowerCase();
      if (!s || seen.has(k) || (core && coreWord(s).includes(core))) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 6);
  const extra: Record<string, string> = {};
  for (const key of ['type', 'plural', 'forms']) {
    const v = str(raw[key], 100);
    if (v) extra[key] = v;
  }
  return {
    word,
    translation: str(raw.translation, 300),
    sentence: str(raw.sentence, 600),
    synonyms,
    extra,
  };
}

function parseModelJson(text: string): Record<string, unknown>[] {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Model geçerli bir cevap vermedi.');
  const data = JSON.parse(m[0]);
  if (!Array.isArray(data.cards)) throw new Error('Model geçerli bir cevap vermedi.');
  return data.cards;
}

/** Kişiye özel günlük sınır (admin panelinden): satır yoksa ya da SQL henüz çalışmadıysa genel sınır; izin kapalıysa 0; okunamazsa null. */
async function dailyLimit(admin: SupabaseClient, userId: string): Promise<number | null> {
  // '*': izin sütunları (ai_on) henüz eklenmemişse de çalışır
  const { data, error } = await admin.from('ai_limits').select('*').eq('user_id', userId).maybeSingle();
  if (error) {
    if (['PGRST205', '42P01'].includes(error.code)) return DAILY_LIMIT; // tablo yok
    console.error('ai_limits', error);
    return null;
  }
  if (data?.ai_on === false) return 0;
  return (data?.ai_daily as number | null | undefined) ?? DAILY_LIMIT;
}

Deno.serve(async (req) => {
  const headers = corsHeaders(req);
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return reply({ error: 'Sadece POST.' }, 405);

  const apiKey = Deno.env.get('NVIDIA_API_KEY') ?? '';
  const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  if (!apiKey && !geminiKey) return reply({ error: 'Sunucuda GEMINI_API_KEY ya da NVIDIA_API_KEY tanımlı değil.' }, 500);

  // Sadece gerçek, giriş yapmış kullanıcılar (anon anahtarıyla gelen istekler reddedilir)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData, error: authError } = await admin.auth.getUser(token);
  const user = userData?.user;
  if (authError || !user) return reply({ error: 'Bu özellik için giriş yapman gerekiyor.' }, 401);
  const userId = user.id;

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply({ error: 'Geçersiz istek.' }, 400); }

  // Kişi başı günlük sınır (NVIDIA kotasını korur). Birim: kelime kartı = 1, essay analizi = ESSAY_COST.
  const useQuota = async (units: number): Promise<Response | null> => {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data: usage, error } = await admin.from('ai_usage').select('words').eq('user_id', userId).gte('at', since);
    if (error) return reply({ error: 'Kullanım bilgisi okunamadı.' }, 500);
    const used = (usage ?? []).reduce((a, r) => a + (r.words as number), 0);
    const limit = await dailyLimit(admin, userId);
    if (limit === null) return reply({ error: 'Kullanım bilgisi okunamadı.' }, 500);
    if (limit === 0) return reply({ error: 'Yapay zekâ erişimin kapalı. Açılması için yöneticiye yaz.' }, 403);
    if (used + units > limit) {
      return reply({ error: 'Günlük yapay zekâ sınırına ulaştın. Yarın tekrar dene.' }, 429);
    }
    await admin.from('ai_usage').insert({ user_id: userId, words: units });
    return null;
  };

  // JSON üreten metin çağrısı: önce Gemini (ana + yedek model), olmazsa NVIDIA. Toplam süre timeoutMs'i aşmaz.
  // Hata durumunda kullanıcıya gösterilecek cevabı döndürür.
  const callModel: CallModel = async (messages, maxTokens, timeoutMs, temperature = 0.2) => {
    const deadline = Date.now() + timeoutMs;
    let status = 0;
    if (geminiKey) {
      const g = await callGemini(geminiKey, {
        system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'),
        parts: messages.filter((m) => m.role === 'user').map((m) => ({ text: m.content })),
        json: true, maxTokens, temperature,
      }, timeoutMs - (apiKey ? NVIDIA_RESERVE_MS : 0));
      if (g.text) return { text: g.text, model: g.model };
      status = g.status;
    }
    const left = deadline - Date.now();
    if (apiKey && left > 5000) {
      try {
        const res = await fetch(NVIDIA_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          // reasoning_effort: uzun "düşünme" aşamasını kısaltır, cevap birkaç kat hızlı gelir
          body: JSON.stringify({ model: MODEL, temperature, max_tokens: maxTokens, reasoning_effort: 'low', messages }),
          signal: AbortSignal.timeout(left),
        });
        if (res.ok) {
          const text = (await res.json()).choices?.[0]?.message?.content;
          if (text) return { text, model: MODEL };
          console.error('NVIDIA boş cevap', MODEL);
        } else {
          console.error('NVIDIA hata', MODEL, res.status, (await res.text()).slice(0, 400));
          status ||= res.status;
        }
      } catch (e) {
        console.error('NVIDIA ulaşılamadı', MODEL, String(e));
        status ||= 504;
      }
    }
    if (status === 429 || status === 503) return reply({ error: 'Yapay zekâ servisi şu an yoğun ya da kotası doldu. Biraz sonra tekrar dene.' }, status);
    if (status === 504) return reply({ error: 'Yapay zekâ servisi zamanında cevap vermedi. Tekrar dene.' }, 504);
    return reply({ error: 'Yapay zekâ servisine ulaşılamadı.' }, 502);
  };

  if (body.action === 'essay') return evaluateEssay(body, admin, useQuota, callModel, reply, apiKey);
  if (body.action === 'speaking') return evaluateSpeaking(body, useQuota, callModel, reply);
  if (body.action === 'transcribe') return transcribeSpeech(body, useQuota, reply);
  // Task 1 görselini ayrı istekte okur (analizle aynı istekte süre sınırı aşılmasın diye)
  if (body.action === 'figure') {
    const image = validImage(body.image);
    if (!image) return reply({ error: 'Görsel geçersiz ya da çok büyük.' }, 400);
    const quota = await useQuota(FIGURE_COST);
    if (quota) return quota;
    const seen = await readFigure(apiKey, image);
    return reply({ notes: seen.text.slice(0, 4000), model: seen.model, error: seen.error.slice(0, 300) });
  }

  // Okuma testi: taranmış kitap sayfasının metnini çıkarır (kullanıcının kendi PDF'i, sayfa sayfa)
  if (body.action === 'ocr') {
    const image = validImage(body.image);
    if (!image) return reply({ error: 'Sayfa görüntüsü geçersiz ya da çok büyük.' }, 400);
    const quota = await useQuota(OCR_COST);
    if (quota) return quota;
    const seen = await readImage(apiKey, image, OCR_PROMPT, 4000, 120_000);
    if (!seen.text) return reply({ error: `Sayfa okunamadı (${seen.error || 'boş cevap'}).` }, 502);
    return reply({ text: seen.text.slice(0, 20000), model: seen.model });
  }
  // Okuma testi: bir pasajın metni + soruları + cevap anahtarı → uygulamanın test biçimi (tek part)
  if (body.action === 'reading-part') {
    const text = typeof body.text === 'string' ? body.text.slice(0, 40000) : '';
    const key = typeof body.key === 'string' ? body.key.slice(0, 8000) : '';
    if (text.length < 200) return reply({ error: 'Pasaj metni çok kısa.' }, 400);
    const quota = await useQuota(PART_COST);
    if (quota) return quota;
    const out = await callModel([
      { role: 'system', content: PART_PROMPT },
      { role: 'user', content: `PART BAŞLIĞI: ${str(body.title, 40) || 'Part'}\n\nCEVAP ANAHTARI (sadece bu partın soru numaralarını kullan):\n${key || '(yok)'}\n\nOCR METNİ:\n${text}` },
    ], 16000, 140_000, 0.1);
    if (out instanceof Response) return out;
    try {
      const m = out.text.match(/\{[\s\S]*\}/);
      if (!m) throw new Error('JSON yok');
      const part = JSON.parse(m[0]);
      if (!Array.isArray(part.passage) || !Array.isArray(part.groups)) throw new Error('eksik alan');
      return reply({ part });
    } catch (e) {
      console.error('Okuma partı çözülemedi', e, out.model, out.text.slice(0, 300));
      return reply({ error: 'Yapay zekâ bu partı düzgün biçime çeviremedi. Tekrar dene.' }, 502);
    }
  }

  const language = str(body.language, 12).toLowerCase() || 'en';
  const words = [...new Set((Array.isArray(body.words) ? body.words : [])
    .map((w) => str(w, 80)).filter(Boolean))].slice(0, MAX_WORDS);
  if (!words.length) return reply({ error: 'En az bir kelime gir.' }, 400);
  const quota = await useQuota(words.length);
  if (quota) return quota;

  const langName = LANG_NAMES[language] ?? language;
  const out = await callModel([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Öğrenilen dil: ${langName}\nKelimeler:\n${words.map((w) => `- ${w}`).join('\n')}` },
  ], 400 * words.length + 2000, 110_000);
  if (out instanceof Response) return out;
  try {
    const cards = parseModelJson(out.text)
      .map((c) => cleanCard(c ?? {}))
      .filter((c): c is NonNullable<typeof c> => !!c);
    return reply({ cards });
  } catch (e) {
    console.error('Model cevabı çözülemedi', e);
    return reply({ error: 'Yapay zekâ anlaşılır bir cevap vermedi. Tekrar dene.' }, 502);
  }
});

/* ------------------------------------------------------------------ IELTS essay değerlendirmesi */

const ESSAY_COST = 25; // günlük sınırdan düşülen birim
const FIGURE_COST = 5;
const OCR_COST = 2;   // sayfa başına
const PART_COST = 5;  // pasaj başına
const OCR_PROMPT = `This image is a scanned page from an IELTS Academic Reading practice book that the user owns.
Transcribe the page text exactly, for the user's private study app. Output plain text only, no commentary:
- Keep headings, paragraph breaks and paragraph letters (A, B, C…) at the start of paragraphs.
- Keep question numbers, instructions, option letters/roman numerals and their text.
- Write tables row by row with " | " between cells.
- Write answer gaps as "______" and keep the question number before the gap.
- Join words hyphenated across line breaks. Skip running headers, page numbers and "Test 1"/"Reading" labels.`;
const PART_PROMPT = `You convert OCR text of ONE IELTS Academic Reading passage (with its questions) into JSON for a study app.
Return ONLY a JSON object, no code fences:
{ "title": "Part 1", "passage_title": "", "passage_subtitle": "",
  "passage": [{ "label": "A", "text": "paragraph text" }],
  "groups": [ ...question groups... ] }
Question group types (copy instructions text into "instructions"):
- { "type": "tfng" | "ynng", "instructions": "...", "questions": [{ "n": 1, "text": "...", "answer": "TRUE" | "FALSE" | "NOT GIVEN" | "YES" | "NO" }] }
- { "type": "mcq", "questions": [{ "n": 1, "text": "...", "options": [{ "key": "A", "text": "..." }], "answer": "B" }] }
- { "type": "mcq_multi", "questions": [{ "n": [20, 21], "text": "...", "options": [...], "answer": ["B", "D"] }] }   (Choose TWO/THREE letters)
- { "type": "matching", "options": [{ "key": "i", "text": "heading" }], "questions": [{ "n": 14, "text": "Paragraph B", "answer": "iv" }] }   (headings, information→paragraph letter, features, sentence endings)
- { "type": "gap", "title": "", "template": "text with {{7}} and {{8}} where gaps are", "questions": [{ "n": 7, "answer": "word" }] }   (summary/notes/flow-chart)
- { "type": "gap", "table": { "headers": ["..."], "rows": [["...", "{{1}}"]] }, "questions": [...] }   (table completion)
- { "type": "gap", "questions": [{ "n": 9, "text": "Sentence with ___ gap.", "answer": "word" }] }   (sentence completion)
- gap with a word box: add "options": [{ "key": "A", "text": "word" }] and the answer is the letter.
- { "type": "short", "questions": [{ "n": 12, "text": "Question?", "answer": "answer" }] }
Rules: keep the passage and question wording exactly as in the OCR text, only fixing obvious OCR errors (broken words, stray characters).
Use the answer key for the answers of this passage's question numbers. In text answers keep alternatives with "/" and optional words in parentheses, e.g. "(the) ocean".
If a paragraph has no letter, use an empty label.`;
const validImage = (v: unknown) => typeof v === 'string' && v.length <= 400_000
  && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : '';
const ESSAY_TASKS: Record<string, { label: string; min: number; criterion: string }> = {
  task2: { label: 'IELTS Writing Task 2 (essay)', min: 250, criterion: 'Task Response' },
  task1: { label: 'IELTS Academic Writing Task 1 (rapor)', min: 150, criterion: 'Task Achievement' },
  gt1: { label: 'IELTS General Training Writing Task 1 (mektup)', min: 150, criterion: 'Task Achievement' },
  free: { label: 'Serbest yazı (IELTS Task 2 ölçütleriyle)', min: 0, criterion: 'Task Response' },
};

// IELTS Writing band tanımlayıcıları (IELTS'in herkese açık yayımladığı "Writing band descriptors",
// Mayıs 2023 güncellemesi). Metin telif hakkıyla korunduğu için birebir değil, ayırt edici özellikleri
// kendi cümlelerimizle özetlenmiştir. Model puanı bu özelliklere ve görevli (examiner) yöntemine göre verir.
const DESCRIPTORS = {
  task2: `TASK RESPONSE (Task 2)
9: Fully addresses all parts of the prompt; a fully developed position directly answers the question; ideas are relevant, fully extended and well supported; lapses in content or support are extremely rare.
8: Sufficiently addresses all parts; a well-developed response with a clear position; ideas relevant, well extended and supported; only occasional omissions or lapses.
7: Addresses all parts of the prompt; presents a clear, developed position throughout; main ideas are extended and supported but there may be a tendency to over-generalise or supporting ideas may lack focus/precision.
6: Addresses all parts, though some more fully than others; presents a relevant position although conclusions may be unclear, unjustified or repetitive; main ideas are relevant but some are insufficiently developed or may lack clarity; some supporting arguments may be less relevant.
5: Addresses the prompt only partially; format may be inappropriate in places; a position is expressed but its development is not always clear; main ideas are limited and not sufficiently developed; there may be irrelevant detail and some repetition.
4: Responds only minimally or tangentially; format may be inappropriate; a position is discernible but unclear; main ideas are difficult to identify and may be repetitive, irrelevant or unsupported.
3 and below: does not adequately address any part of the prompt; no relevant position; few ideas, largely undeveloped or irrelevant.`,
  task1: `TASK ACHIEVEMENT (Academic Task 1)
9: All requirements of the task are fully and appropriately satisfied; lapses are extremely rare.
8: Covers all requirements appropriately, relevantly and sufficiently; key features are skilfully selected, clearly presented, highlighted and illustrated; occasional omissions or lapses.
7: Covers the requirements; content is relevant and accurate; presents a clear overview of main trends, differences or stages; key features are clearly presented and highlighted but could be more fully extended or illustrated.
6: Focuses on the requirements; presents an overview with information appropriately selected; key features are adequately highlighted, but some details may be irrelevant, inappropriate or inaccurate; some key features may be missing or under-developed.
5: Generally addresses the task; format may be inappropriate in places; recounts detail mechanically with no clear overview (or no data to support the description); key features are inadequately covered; may focus on details.
4: Attempts to address the task but does not cover all key features; format may be inappropriate; may confuse key features with detail; parts may be unclear, irrelevant, repetitive or inaccurate.
3 and below: fails to address the task; very limited content, largely irrelevant or inaccurate.`,
  gt1: `TASK ACHIEVEMENT (General Training Task 1 — letter)
9: All requirements fully satisfied; all bullet points fully and appropriately covered; purpose fully clear; tone consistently appropriate.
8: All requirements covered appropriately and sufficiently; all bullet points clearly presented, highlighted and extended; purpose clear; tone consistent and appropriate; occasional lapses.
7: Covers all requirements; all bullet points presented and highlighted but could be more fully extended; purpose clear; tone consistent and appropriate with possible minor lapses.
6: Addresses the requirements; all bullet points covered but some unevenly or inadequately; purpose generally clear though there may be inconsistencies in tone.
5: Generally addresses the task; may not cover all bullet points or some are covered only partially; purpose may be unclear at times; tone may be variable and sometimes inappropriate.
4: Attempts to address the task; does not cover all bullet points; purpose unclear; tone may be inappropriate.
3 and below: fails to address the task; purpose unclear; very limited relevant content.`,
  coherence: `COHERENCE AND COHESION
9: The message can be followed effortlessly; cohesion is used in a way that attracts no attention; paragraphing is skilfully managed.
8: The message can be followed with ease; information and ideas are logically sequenced and cohesion is well managed; occasional lapses; paragraphing is used sufficiently and appropriately.
7: Information and ideas are logically organised with clear progression throughout; a range of cohesive devices, including reference and substitution, is used flexibly but with some inaccuracies or some over/under-use; paragraphing is generally effective and each paragraph has a clear central topic.
6: Information and ideas are arranged coherently with clear overall progression; cohesive devices are used to some good effect but cohesion within and/or between sentences may be faulty or mechanical (e.g. overuse of linkers); referencing and substitution may be unclear or repetitive; paragraphing may not always be logical and the central topic may not always be clear.
5: Organisation is evident but not wholly logical and there may be a lack of overall progression; relationships between ideas can be followed but sentences are not fluently linked; limited range or overuse of cohesive devices with some inaccuracy; writing may be repetitive because of inadequate referencing; paragraphing may be inadequate or missing.
4: Ideas are evident but not arranged coherently; no clear progression; relationships between ideas are unclear or inadequately marked; basic cohesive devices used inaccurately or repetitively; paragraphing absent or confusing.
3 and below: no apparent logical organisation; ideas discernible but difficult to relate; minimal use of linking.`,
  lexical: `LEXICAL RESOURCE
9: Full flexibility and precise use; wide range of vocabulary used accurately and appropriately with very natural and sophisticated control of lexical features; minor errors in spelling and word formation are extremely rare.
8: A wide resource is used fluently and flexibly to convey precise meanings; skilful use of uncommon and idiomatic items when appropriate, despite occasional inaccuracies in word choice and collocation; occasional errors in spelling/word formation with minimal impact.
7: Sufficient resource to allow some flexibility and precision; some ability to use less common and idiomatic items; awareness of style and collocation, though inappropriacies occur; only a few errors in spelling/word formation that do not detract from clarity.
6: Generally adequate and appropriate resource; meaning is generally clear despite a rather restricted range or lack of precision in word choice; if risks are taken, some wrong word choice; some errors in spelling/word formation that do not impede communication.
5: Limited but minimally adequate resource; simple vocabulary may be used accurately but the range does not permit much variation; frequent lapses in appropriacy and/or repetition; errors in spelling/word formation may be noticeable and cause some difficulty for the reader.
4: Limited and inadequate or unrelated vocabulary; basic vocabulary used repetitively; inappropriate use of lexical chunks (e.g. memorised phrases, formulaic language); errors may impede meaning.
3 and below: very limited range; errors predominate and may severely distort meaning.`,
  grammar: `GRAMMATICAL RANGE AND ACCURACY
9: A wide range of structures used with full flexibility and control; punctuation and grammar are used appropriately throughout; minor errors are extremely rare.
8: A wide range of structures used flexibly and accurately; the majority of sentences are error-free; punctuation is well managed; occasional, non-systematic errors and inappropriacies with minimal impact.
7: A variety of complex structures used with some flexibility and accuracy; grammar and punctuation are generally well controlled and error-free sentences are frequent; a few errors in grammar may persist but do not impede communication.
6: A mix of simple and complex sentence forms but flexibility is limited; more complex structures are not as accurate as simple ones; errors in grammar and punctuation occur but rarely impede communication.
5: Range of structures is limited and rather repetitive; complex sentences are attempted but tend to be faulty; greatest accuracy is in simple sentences; grammatical errors may be frequent and cause some difficulty for the reader; punctuation may be faulty.
4: Very limited range of structures; subordinate clauses are rare and simple sentences predominate; some structures are produced accurately but grammatical errors are frequent and may impede meaning; punctuation is often faulty or inadequate.
3 and below: sentence forms attempted but errors in grammar and punctuation predominate and distort meaning.`,
};

// Resmi tanımlayıcı metni (Mayıs 2023) Supabase'deki gizli tablodan okunur; telif hakkı nedeniyle
// herkese açık depoda tutulmaz. Tablo yoksa yukarıdaki özetler kullanılır.
let descriptorCache: Record<string, string> | null = null;
async function officialDescriptors(admin: SupabaseClient): Promise<Record<string, string> | null> {
  if (descriptorCache) return descriptorCache;
  const { data, error } = await admin.from('ielts_descriptors').select('key, content');
  if (error || !data?.length) return null;
  descriptorCache = Object.fromEntries(data.map((r: { key: string; content: string }) => [r.key, r.content]));
  return descriptorCache;
}

function essayPrompt(taskKey: string, official: Record<string, string> | null): string {
  const isTask1 = taskKey === 'task1' || taskKey === 'gt1';
  const officialText = official?.[isTask1 ? 'task1' : 'task2'];
  const variant = taskKey === 'task1'
    ? 'This is an ACADEMIC Task 1 (report on visual data): apply the lines marked (Academic) and ignore those marked (General Training).'
    : taskKey === 'gt1'
      ? 'This is a GENERAL TRAINING Task 1 (letter): apply the lines marked (General Training) and ignore those marked (Academic).'
      : 'This is a Task 2 essay.';
  const descriptorBlock = officialText
    ? `OFFICIAL IELTS WRITING BAND DESCRIPTORS (public version, updated May 2023) — apply them word for word:\n${officialText}\n\n${variant}`
    : `${taskKey === 'task1' ? DESCRIPTORS.task1 : taskKey === 'gt1' ? DESCRIPTORS.gt1 : DESCRIPTORS.task2}\n\n${DESCRIPTORS.coherence}\n\n${DESCRIPTORS.lexical}\n\n${DESCRIPTORS.grammar}`;
  return `You are a certified IELTS Writing examiner. Assess the candidate's response strictly against the IELTS Writing band descriptors below, exactly as a trained examiner would.

${descriptorBlock}

EXAMINER METHOD (follow exactly):
1. Rate each of the four criteria independently; do not let one criterion influence another.
2. For each criterion, find the band whose description best fits the response. Official rule: "A script must fully fit the positive features of the descriptor at a particular level." If it does not fully fit a band's positive features, award the band below. Features marked in **bold** are negative features that LIMIT the rating: if one applies, the response cannot be rated above that band for that criterion. Use whole bands per criterion; use a half band only when the response sits clearly between two bands.
   Official rules: responses of 20 words or fewer are rated at Band 1; any copied rubric (words copied from the question) must be discounted; Band 0 only if not attempted, not in English, or proven to be totally memorised.
3. Base every judgement on evidence in the text. Do not reward length, memorised phrases or "impressive" words used inaccurately; do not penalise British/American spelling variation if used consistently.
4. Task penalties: if the response is under the minimum word count, it cannot fully address/cover the task and the task criterion must reflect this (typically capped around band 5–6 depending on how far under). Words copied verbatim from the question are not counted. An off-topic, memorised or largely irrelevant response must receive a low task score. For Task 2, a response without a clear position cannot score above 5 for Task Response.
5. Be calibrated: most real candidates score between 5 and 7. Bands 8–9 require near-native control. Neither generous nor harsh.

OUTPUT: valid JSON only, no prose and no code fences, in exactly this shape:
{
  "criteria": {
    "task": {"band": 6, "descriptor": "...", "evidence": ["exact quote", "..."], "next_band": "...", "comment": "..."},
    "coherence": {"band": 6, "descriptor": "...", "evidence": ["..."], "next_band": "...", "comment": "..."},
    "lexical": {"band": 6, "descriptor": "...", "evidence": ["..."], "next_band": "...", "comment": "..."},
    "grammar": {"band": 6, "descriptor": "...", "evidence": ["..."], "next_band": "...", "comment": "..."}
  },
  "summary": "...",
  "strengths": ["..."],
  "improvements": ["..."],
  "errors": [{"original": "...", "correction": "...", "type": "grammar", "explanation": "..."}],
  "band9_tips": ["..."],
  "improved_sentence": {"original": "...", "improved": "..."},
  "vocab_suggestions": [{"word": "...", "original": "...", "suggestion": "...", "why": "..."}]
}

FIELD RULES:
- "descriptor": which band-descriptor features this response matches (paraphrase them).
- "evidence": 1–3 short quotes copied EXACTLY from the response that justify the band.
- "next_band": what is specifically missing to reach the next band up, referring to that band's descriptor features.
- "comment": a short overall judgement for the criterion.
- "errors": real errors only (max 15, most important first); "original" must be copied EXACTLY from the response; type is one of grammar, vocabulary, spelling, punctuation, style.
- "band9_tips": 2–4 concrete, actionable tips. "improved_sentence": rewrite one weak sentence at band 8–9 level.
- LANGUAGE: write descriptor, next_band, comment, summary, strengths, improvements, explanations, band9_tips and why fields in TURKISH. Keep quotes, corrections and example sentences in English.`;
}

const band = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(9, Math.max(0, Math.round(n * 2) / 2)) : null;
};
const strList = (v: unknown, max: number, len: number) =>
  (Array.isArray(v) ? v : []).map((s) => str(s, len)).filter(Boolean).slice(0, max);

/** Görseli önce Gemini ile okur; okuyamazsa kalan sürede NVIDIA'daki görüntü modellerini dener. */
async function readImage(apiKey: string, image: string, prompt: string, maxTokens: number, budgetMs = 115_000): Promise<{ text: string; model: string; error: string }> {
  const deadline = Date.now() + budgetMs;
  const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  let error = '';
  if (geminiKey) {
    const [, mime, data] = image.match(/^data:(image\/\w+);base64,(.+)$/) ?? [];
    const g = await callGemini(geminiKey, {
      parts: [{ inline_data: { mime_type: mime, data } }, { text: prompt }],
      maxTokens: maxTokens + 3000, temperature: 0.1,
    }, apiKey ? Math.round(budgetMs * 0.7) : budgetMs);
    if (g.text) return { text: g.text, model: g.model, error: '' };
    error = g.error;
  }
  const left = deadline - Date.now();
  if (!apiKey || left < 5000) return { text: '', model: '', error };
  const seen = await readImageNvidia(apiKey, image, prompt, maxTokens, left);
  return { ...seen, error: [error, seen.error].filter(Boolean).join(' · ') };
}

/**
 * Görseli görüntü modellerine aynı anda gönderir (birkaç saniye arayla); ilk düzgün cevap kullanılır, diğerleri iptal edilir.
 * NVIDIA'nın ücretsiz sunucuları yoğunken tek bir model uzun süre bekletebiliyor. Hata nedenleri rapora yazılır.
 */
function readFigure(apiKey: string, image: string, budgetMs = 115_000) {
  return readImage(apiKey, image, FIGURE_PROMPT, 1200, budgetMs);
}

async function readImageNvidia(apiKey: string, image: string, prompt: string, maxTokens: number, budgetMs: number): Promise<{ text: string; model: string; error: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  const errors: string[] = [];
  const attempt = async (model: string, delayMs: number): Promise<{ text: string; model: string }> => {
    const name = model.split('/')[1];
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (ctrl.signal.aborted) throw new Error('iptal');
    let res: Response;
    try {
      res = await fetch(NVIDIA_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: maxTokens,
          // GLM'de uzun "düşünme" aşaması kapatılır (cevap birkaç kat hızlı); diğer modeller bu ayarı tanımayabilir
          ...(model.startsWith('z-ai/') ? { reasoning_effort: 'low' } : {}),
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: image } },
              { type: 'text', text: prompt },
            ],
          }],
        }),
        signal: ctrl.signal,
      });
    } catch (e) {
      if (!ctrl.signal.aborted) console.error('Görsel modeli ulaşılamadı', model, e);
      errors.push(`${name}: ${ctrl.signal.aborted ? 'zaman aşımı' : 'bağlantı hatası'}`);
      throw e;
    }
    if (!res.ok) {
      console.error('Görsel modeli hata', model, res.status, (await res.text()).slice(0, 300));
      errors.push(`${name}: HTTP ${res.status}`);
      throw new Error('http');
    }
    try {
      const data = await res.json();
      // "Düşünen" modellerin düşünme bölümü atılır
      const text = String(data.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (text.length > 40) return { text, model };
    } catch { /* gövde okunamadı */ }
    errors.push(`${name}: boş cevap`);
    throw new Error('boş');
  };
  try {
    const win = await Promise.any(VISION_MODELS.map((m, i) => attempt(m, i * 3_000)));
    return { ...win, error: '' };
  } catch {
    return { text: '', model: '', error: errors.join(' · ') || 'süre doldu' };
  } finally {
    clearTimeout(timer);
    ctrl.abort(); // kazanan belli: diğer istekleri kes
  }
}

async function evaluateEssay(
  body: Record<string, unknown>,
  admin: SupabaseClient,
  useQuota: (units: number) => Promise<Response | null>,
  callModel: CallModel,
  reply: (b: unknown, status?: number) => Response,
  apiKey: string,
): Promise<Response> {
  const started = Date.now();
  const task = ESSAY_TASKS[String(body.task)] ?? ESSAY_TASKS.task2;
  // Academic Task 1 görseli (uygulamada küçültülmüş JPEG/PNG/WebP)
  // Uygulama görseli önce ayrı istekte okutup okunanları (figure_notes) gönderir; eski sürümler görseli doğrudan gönderir
  const image = String(body.task) === 'task1' ? validImage(body.image) : '';
  const givenNotes = String(body.task) === 'task1' && typeof body.figure_notes === 'string' ? body.figure_notes.trim().slice(0, 4000) : '';
  const givenFailed = String(body.task) === 'task1' && body.figure_failed === true;
  const essay = typeof body.body === 'string' ? body.body.trim().slice(0, 15000) : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 3000) : '';
  const count = essay.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
  // Öğrencinin destesindeki (çalıştığı) kelimeler: yazıda doğal kullanılabilecek yerler önerilir
  const targets = (Array.isArray(body.target_words) ? body.target_words : []).slice(0, 80)
    .map((t: Record<string, unknown>) => ({ word: str(t?.word, 80), translation: str(t?.translation, 120) }))
    .filter((t: { word: string }) => t.word);
  if (count < 30) return reply({ error: 'Analiz için en az 30 kelimelik bir yazı gerekli.' }, 400);
  const quota = await useQuota(ESSAY_COST);
  if (quota) return quota;

  // 1) Görsel varsa önce görüntü modeli verileri okur. Okuyamazsa analiz yine de sadece soru metniyle yapılır.
  let figure = givenNotes;
  let figureStatus: 'none' | 'used' | 'failed' = givenNotes ? 'used' : givenFailed ? 'failed' : 'none';
  let figureModel = givenNotes ? str(body.figure_model, 120) : '';
  let figureError = givenFailed ? str(body.figure_error, 300) : '';
  if (image && !givenNotes && !givenFailed) {
    const seen = await readFigure(apiKey, image, 50_000);
    figure = seen.text.slice(0, 4000);
    figureModel = seen.model;
    figureError = seen.error;
    figureStatus = figure ? 'used' : 'failed';
  }
  const figureText = figure
    ? '\n\nGÖREV GÖRSELİ — bir görüntü modelinin görselden okuduğu veriler. Yazıdaki rakamları, karşılaştırmaları ve '
      + 'genel bakışı (overview) bunlarla karşılaştır: yanlış ya da uydurma veri, eksik ana eğilim/önemli özellik veya '
      + 'overview yoksa Task Achievement puanına yansıt. Okumada küçük belirsizlikler olabilir; küçük sayı farklarını ceza sebebi yapma.\n'
      + figure
    : figureStatus === 'failed'
      ? '\n\n(Görevin görseli okunamadı. Sadece soru metnine göre değerlendir; verilerin doğruluğu hakkında kesin hüküm verme.)'
      : '';

  // 2) Değerlendirme. Supabase fonksiyonları ~150 sn'de kesilir: görsel okuma süresi buradan düşülür.
  const out = await callModel([
    { role: 'system', content: essayPrompt(String(body.task), await officialDescriptors(admin)) },
    {
      role: 'user',
      content: `Görev türü: ${task.label}${task.min ? ` · alt sınır ${task.min} kelime` : ''}\nKelime sayısı: ${count}\n\n`
        + `SORU:\n${prompt || '(soru verilmedi; yazının konusundan çıkar)'}${figureText}\n\nYAZI:\n${essay}`
        + (targets.length
          ? `\n\nÖĞRENCİNİN ÇALIŞTIĞI KELİMELER (destesinden):\n${targets.map((t: { word: string; translation: string }) => `- ${t.word}${t.translation ? ` (${t.translation})` : ''}`).join('\n')}\n\n`
            + 'Bu listedeki kelimelerden, yazıdaki bir cümleye anlamı bozmadan ve doğal şekilde oturanları bul; '
            + '"vocab_suggestions" alanına yaz (en fazla 8, sadece gerçekten uygun olanlar, zorlama yok). '
            + '"word" listedeki kelime olmalı; "original" yazıdan BİREBİR alıntı; "suggestion" o cümlenin kelimeyi kullanan yeni hâli; '
            + '"why" kısa Türkçe açıklama. Uygun yer yoksa boş dizi ver.'
          : ''),
    },
  ], 12000, 140_000 - (Date.now() - started), 0.1);
  if (out instanceof Response) return out;

  try {
    const m = out.text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('JSON yok');
    const raw = JSON.parse(m[0]);
    const criteria: Record<string, { band: number; comment: string; descriptor: string; evidence: string[]; next_band: string }> = {};
    for (const k of ['task', 'coherence', 'lexical', 'grammar']) {
      const c = raw.criteria?.[k] ?? {};
      const b = band(c.band);
      if (b === null) throw new Error(`${k} bandı yok`);
      criteria[k] = {
        band: b,
        comment: str(c.comment, 800),
        descriptor: str(c.descriptor, 600),
        evidence: strList(c.evidence, 3, 240),
        next_band: str(c.next_band, 500),
      };
    }
    // IELTS gibi: dört ölçütün ortalaması, en yakın yarım banda yuvarlanır (x.25 → x.5, x.75 → x+1)
    const avg = Object.values(criteria).reduce((a, c) => a + c.band, 0) / 4;
    const errors = (Array.isArray(raw.errors) ? raw.errors : []).slice(0, 20).map((e: Record<string, unknown>) => ({
      original: str(e?.original, 300),
      correction: str(e?.correction, 300),
      type: ['grammar', 'vocabulary', 'spelling', 'punctuation', 'style'].includes(String(e?.type)) ? String(e.type) : 'grammar',
      explanation: str(e?.explanation, 400),
    })).filter((e: { original: string; correction: string }) => e.original && e.correction);
    const report = {
      overall: Math.round(avg * 2) / 2,
      criterion_name: task.criterion,
      criteria,
      summary: str(raw.summary, 1000),
      strengths: strList(raw.strengths, 6, 400),
      improvements: strList(raw.improvements, 6, 400),
      errors,
      band9_tips: strList(raw.band9_tips, 5, 400),
      improved_sentence: raw.improved_sentence?.original && raw.improved_sentence?.improved
        ? { original: str(raw.improved_sentence.original, 500), improved: str(raw.improved_sentence.improved, 600) }
        : null,
      words: count,
      model: out.model,
      descriptor_source: descriptorCache ? 'official-2023' : 'summary',
      figure_status: figureStatus,
      figure_model: figureModel,
      figure_error: figureError.slice(0, 300),
      figure_notes: figure.slice(0, 2500),
      vocab_suggestions: (() => {
        const allowed = new Set(targets.map((t: { word: string }) => t.word.toLowerCase()));
        return (Array.isArray(raw.vocab_suggestions) ? raw.vocab_suggestions : []).slice(0, 10)
          .map((v: Record<string, unknown>) => ({
            word: str(v?.word, 80), original: str(v?.original, 400), suggestion: str(v?.suggestion, 500), why: str(v?.why, 300),
          }))
          // sadece öğrencinin listesindeki kelimeler (model uydurmasın)
          .filter((v: { word: string; original: string; suggestion: string }) =>
            v.original && v.suggestion && allowed.has(v.word.toLowerCase()));
      })(),
    };
    return reply({ report });
  } catch (e) {
    console.error('Essay değerlendirmesi çözülemedi', e, out.model, out.text.slice(0, 500));
    return reply({ error: 'Yapay zekâ anlaşılır bir değerlendirme vermedi. Tekrar dene.' }, 502);
  }
}

/* ------------------------------------------------------------------ IELTS Speaking değerlendirmesi */

// IELTS Speaking band tanımlayıcıları (IELTS'in herkese açık "Speaking Band Descriptors" belgesi).
// Metin telifli olduğu için birebir değil, ayırt edici özellikler kendi cümlelerimizle özetlenmiştir.
const SPEAKING_DESCRIPTORS = `FLUENCY AND COHERENCE
9: Speaks fluently; repetition or self-correction is very rare; any pausing is only to plan CONTENT, never to find words or grammar; cohesion is fully natural; topics are developed fully, coherently and appropriately.
8: Fluent, with only occasional repetition/self-correction; hesitation is mostly about content, only occasionally about language; topic development is coherent, relevant and appropriate.
7: Keeps going and produces long turns without noticeable effort; some hesitation, repetition or self-correction, often mid-sentence, signals trouble accessing language BUT does not damage coherence; discourse markers, connectives and cohesive devices are used flexibly.
6: Keeps going and is willing to produce long turns; coherence is sometimes lost through hesitation, repetition or self-correction; uses a range of discourse markers and connectives, though not always appropriately.
5: Keeps going but relies on repetition, self-correction and/or slow speech to keep going; hesitation is noticeable and often about finding words/grammar; overuses certain connectives and discourse markers; produces simple speech fluently, but complex communication causes fluency problems.
4: Cannot respond without noticeable pauses and may speak slowly, with frequent repetition and self-correction; links basic sentences but with repetitious connectives and some breakdowns in coherence.
3: Frequent, sometimes long, pauses while searching for words; limited ability to link simple sentences or go beyond simple answers; often cannot convey the basic message.
2 and below: long pauses before nearly every word / essentially no communicative speech.

LEXICAL RESOURCE
9: Total flexibility and precision in all contexts; sustained, accurate, idiomatic language.
8: Wide resource used readily and flexibly on all topics to convey precise meaning; skilful use of less common and idiomatic items despite occasional inaccuracy in word choice/collocation; effective paraphrase when needed.
7: Resource used flexibly on a variety of topics; some use of less common/idiomatic items and awareness of style and collocation, though inappropriacies occur; effective paraphrase.
6: Resource sufficient to discuss topics at length; some inappropriate word choice but meaning stays clear; generally able to paraphrase successfully.
5: Manages to talk about familiar AND unfamiliar topics but with limited flexibility; attempts paraphrase with mixed success.
4: Able to talk about familiar topics but can only convey basic meaning on unfamiliar topics; frequent word-choice errors; rarely attempts paraphrase.
3: Simple vocabulary mostly for personal information; inadequate for unfamiliar topics.
2 and below: isolated words or memorised utterances only.

GRAMMATICAL RANGE AND ACCURACY
9: Precise and accurate structures at all times apart from native-like slips.
8: Wide range of structures used flexibly; the majority of sentences are error-free; occasional inappropriacies and non-systematic errors; a few basic errors may persist.
7: A range of structures used flexibly; error-free sentences are frequent; simple and complex sentences both used effectively despite some errors; a few basic errors persist.
6: Mix of short and complex sentence forms and a variety of structures but with limited flexibility; errors frequent in complex structures but rarely impede communication.
5: Basic sentence forms produced with reasonable accuracy; limited range of more complex structures, which usually contain errors and may cause some comprehension problems.
4: Basic sentence forms and some short utterances are correct; subordinate structures are rare; errors are frequent and may cause misunderstanding.
3: Basic sentence forms attempted; numerous errors except in memorised utterances.
2 and below: no evidence of basic sentence forms.`;

const SPEAKING_PROMPT = `You are a certified IELTS Speaking examiner. You are given a machine-generated TRANSCRIPT of a candidate's mock speaking test (Part 1 interview, Part 2 long turn, Part 3 discussion) plus timing statistics. Assess it exactly as a trained examiner would, using the public IELTS Speaking band descriptors below.

${SPEAKING_DESCRIPTORS}

EXAMINER METHOD (follow exactly):
1. The test is rated HOLISTICALLY: one whole band (0-9, no halves) per criterion for the whole performance, not per answer. Rate each criterion independently.
2. A band is awarded only when the performance fits its positive features. If it does not fully fit, award the band below. Weigh the whole sample, not the best moments.
3. Each transcript is labelled. "verbatim" = an AI audio transcriber wrote down exactly what was said, KEEPING fillers (um, er), repetitions, false starts and self-corrections, and marking long silences as [pause]: treat these as real evidence of hesitation and self-correction. "recognition" = browser speech recognition, which has NO reliable punctuation and may drop fillers, false starts and repetitions. For both, do NOT penalise punctuation, capitalisation or spelling. A strange word that sounds like a plausible mis-hearing may be a recognition error: do not count it as a vocabulary or grammar error. Real grammar errors (tense, agreement, articles, prepositions, word order, missing words) that appear in the transcript are real, because recognition does not invent them.
4. A "recognition" transcript cleans speech up and makes candidates look MORE fluent than they were. Be calibrated against inflation: do not give 7+ for Fluency unless the statistics and the text show long, well-developed turns produced readily. Use the statistics:
   - "words" and "secs" per answer, and "wpm" (words per minute). Natural fluent speech is roughly 110-170 wpm; below ~80 wpm over a whole answer suggests laboured speech; a very high wpm with little content is not a plus.
   - "latency_s": seconds before the first words. Over ~3 s repeatedly signals trouble planning.
   - "pauses" and "max_gap_s": counts of silences over ~2.5 s and the longest one while speaking. Several long gaps point to language-searching hesitation.
5. Development expectations: Part 1 answers should usually be 2-4 sentences, not one-word or one-line replies. Part 2 is meant to last about 2 minutes: under ~75 s clearly limits Fluency and Coherence (an examiner would have to prompt the candidate) and also limits topic development; check that the cue-card points are covered and the talk has a structure. Part 3 should show extended, abstract reasoning with justification and examples, not repeated Part 1-style answers.
6. Memorised or formulaic phrases, off-topic answers, and "impressive" words used inaccurately are discounted. Reward appropriacy and precision, not rare words. Spoken grammar is judged as speech: contractions, incomplete sentences and restarts are normal.
7. Be realistic: most real candidates fall between bands 5 and 7. Bands 8-9 need near-native control. Do not be generous or harsh.
8. PRONUNCIATION cannot be judged from a transcript. Do NOT give it a band. Say so briefly in "pronunciation.comment" and, if the transcript contains words that are likely mis-heard because of mispronunciation (a recognised word that makes no sense in context but sounds like the intended word), list at most 5 in "pronunciation.watch" with low confidence. If there are none, use an empty list.

OUTPUT: valid JSON only, no prose and no code fences, in exactly this shape:
{
  "criteria": {
    "fluency": {"band": 6, "comment": "...", "evidence": ["exact quote", "..."], "next_band": "..."},
    "lexical": {"band": 6, "comment": "...", "evidence": ["..."], "next_band": "..."},
    "grammar": {"band": 6, "comment": "...", "evidence": ["..."], "next_band": "..."}
  },
  "pronunciation": {"comment": "...", "watch": [{"heard": "...", "likely": "...", "note": "..."}]},
  "parts": [{"part": 1, "comment": "..."}],
  "summary": "...",
  "strengths": ["..."],
  "improvements": ["..."],
  "errors": [{"original": "...", "correction": "...", "type": "grammar", "explanation": "..."}],
  "upgrades": [{"original": "...", "better": "...", "why": "..."}],
  "model_answer": {"question": "...", "answer": "..."},
  "practice_plan": ["..."]
}

FIELD RULES:
- "evidence": 1-3 short quotes copied EXACTLY from the transcript (or a statistic such as "Part 2: 71 s, 118 wpm") that justify the band.
- "next_band": what is specifically missing to reach the next band up.
- "parts": one entry for each part that appears in the input, a short comment on how that part went (development, relevance, timing).
- "errors": real errors only (max 15, most important first); "original" must be copied EXACTLY from the transcript; type is one of grammar, vocabulary, collocation, other.
- "upgrades": up to 6 natural vocabulary/phrase improvements for words the candidate actually said; "original" exact quote; "better" a more precise or idiomatic alternative that fits that sentence.
- "model_answer": pick the candidate's weakest answer and rewrite it at about band 7-8 level, keeping the candidate's own ideas; spoken style, 60-120 words; "question" is that question.
- "practice_plan": 3-5 concrete, short exercises for the next week.
- LANGUAGE: write comment, next_band, summary, strengths, improvements, explanation, why, note and practice_plan fields in TURKISH. Keep quotes, corrections, upgrades and the model answer in English.`;

async function evaluateSpeaking(
  body: Record<string, unknown>,
  useQuota: (units: number) => Promise<Response | null>,
  callModel: CallModel,
  reply: (b: unknown, status?: number) => Response,
): Promise<Response> {
  const n = (v: unknown, max = 100000) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Math.min(max, Math.max(0, Number(v))) : null);
  const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 24).map((a: Record<string, unknown>) => ({
    part: [1, 2, 3].includes(Number(a?.part)) ? Number(a.part) : 1,
    q: str(a?.q, 500),
    text: typeof a?.text === 'string' ? a.text.replace(/\s+/g, ' ').trim().slice(0, 6000) : '',
    secs: n(a?.secs, 900),
    words: n(a?.words, 5000),
    wpm: n(a?.wpm, 600),
    latency: n(a?.latency, 600),
    pauses: n(a?.pauses, 200),
    maxGap: n(a?.maxGap, 600),
    notes: str(a?.notes, 600),
    verbatim: a?.verbatim === true,
  }));
  const spoken = answers.reduce((t, a) => t + (a.text ? a.text.split(' ').length : 0), 0);
  if (spoken < 60) return reply({ error: 'Değerlendirme için konuşma çok kısa (en az ~60 kelime gerekli).' }, 400);
  const quota = await useQuota(ESSAY_COST);
  if (quota) return quota;

  const blocks = answers.map((a, i) => {
    const stats = [
      a.secs !== null ? `secs=${Math.round(a.secs)}` : '', a.words !== null ? `words=${a.words}` : '',
      a.wpm !== null ? `wpm=${Math.round(a.wpm)}` : '', a.latency !== null ? `latency_s=${a.latency.toFixed(1)}` : '',
      a.pauses !== null ? `pauses=${a.pauses}` : '', a.maxGap !== null ? `max_gap_s=${a.maxGap.toFixed(1)}` : '',
    ].filter(Boolean).join(', ');
    return `[Answer ${i + 1} · Part ${a.part}]\nQuestion: ${a.q}\nStats: ${stats}${a.notes ? `\nCandidate's notes during preparation: ${a.notes}` : ''}\nTranscript (${a.verbatim ? 'verbatim' : 'recognition'}): ${a.text || '(nothing recognised)'}`;
  }).join('\n\n');
  const parts = [...new Set(answers.map((a) => a.part))].sort().join(', ');

  const out = await callModel([
    { role: 'system', content: SPEAKING_PROMPT },
    { role: 'user', content: `Parts present: ${parts}\n\n${blocks}` },
  ], 12000, 140_000, 0.1);
  if (out instanceof Response) return out;

  try {
    const m = out.text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('JSON yok');
    const raw = JSON.parse(m[0]);
    const criteria: Record<string, { band: number; comment: string; evidence: string[]; next_band: string }> = {};
    for (const k of ['fluency', 'lexical', 'grammar']) {
      const c = raw.criteria?.[k] ?? {};
      const b = Number(c.band);
      if (!Number.isFinite(b)) throw new Error(`${k} bandı yok`);
      criteria[k] = {
        band: Math.min(9, Math.max(0, Math.round(b))), // Speaking: her ölçüt tam band
        comment: str(c.comment, 900),
        evidence: strList(c.evidence, 3, 260),
        next_band: str(c.next_band, 500),
      };
    }
    // IELTS gibi ortalama, en yakın yarım banda (x.25 → x.5, x.75 → x+1). Telaffuz metinden ölçülemediği için dışarıda.
    const avg = Object.values(criteria).reduce((a, c) => a + c.band, 0) / 3;
    const errors = (Array.isArray(raw.errors) ? raw.errors : []).slice(0, 20).map((e: Record<string, unknown>) => ({
      original: str(e?.original, 300),
      correction: str(e?.correction, 300),
      type: ['grammar', 'vocabulary', 'collocation', 'other'].includes(String(e?.type)) ? String(e.type) : 'grammar',
      explanation: str(e?.explanation, 400),
    })).filter((e: { original: string; correction: string }) => e.original && e.correction);
    const report = {
      overall: Math.round(avg * 2) / 2,
      criteria,
      pronunciation: {
        comment: str(raw.pronunciation?.comment, 600),
        watch: (Array.isArray(raw.pronunciation?.watch) ? raw.pronunciation.watch : []).slice(0, 5).map((w: Record<string, unknown>) => ({
          heard: str(w?.heard, 80), likely: str(w?.likely, 80), note: str(w?.note, 300),
        })).filter((w: { heard: string }) => w.heard),
      },
      parts: (Array.isArray(raw.parts) ? raw.parts : []).slice(0, 3).map((p: Record<string, unknown>) => ({
        part: Number(p?.part), comment: str(p?.comment, 700),
      })).filter((p: { part: number; comment: string }) => [1, 2, 3].includes(p.part) && p.comment),
      summary: str(raw.summary, 1200),
      strengths: strList(raw.strengths, 6, 400),
      improvements: strList(raw.improvements, 6, 400),
      errors,
      upgrades: (Array.isArray(raw.upgrades) ? raw.upgrades : []).slice(0, 8).map((u: Record<string, unknown>) => ({
        original: str(u?.original, 200), better: str(u?.better, 300), why: str(u?.why, 300),
      })).filter((u: { original: string; better: string }) => u.original && u.better),
      model_answer: raw.model_answer?.answer
        ? { question: str(raw.model_answer.question, 400), answer: str(raw.model_answer.answer, 1500) } : null,
      practice_plan: strList(raw.practice_plan, 6, 300),
      words: spoken,
      model: out.model,
    };
    return reply({ report });
  } catch (e) {
    console.error('Speaking değerlendirmesi çözülemedi', e, out.model, out.text.slice(0, 500));
    return reply({ error: 'Yapay zekâ anlaşılır bir değerlendirme vermedi. Tekrar dene.' }, 502);
  }
}

/* ------------------------------------------------------------------ Speaking: ses kaydını yazıya çevirme (Gemini) */

// Tarayıcının konuşma tanıması araya giren "um/er", tekrar ve yarım kalan cümleleri siler ve sık hata yapar.
// Ses dosyası Gemini'ye verilir; metin söylenenin birebir dökümü olur (akıcılık değerlendirmesi için önemli).
const GEMINI_BASE = Deno.env.get('GEMINI_BASE_URL') ?? 'https://generativelanguage.googleapis.com';
const GEMINI_MODELS = [...new Set([
  Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.8-flash',
  Deno.env.get('GEMINI_FALLBACK_MODEL') ?? 'gemini-3.5-flash-lite',
].filter(Boolean))];

type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } };
type GeminiRequest = { system?: string; parts: GeminiPart[]; json?: boolean; maxTokens: number; temperature: number };

/** Gemini modellerini sırayla dener. Hata, zaman aşımı, boş ya da yarım kalan cevapta sonrakine geçer; hepsi budgetMs içinde biter. */
async function callGemini(apiKey: string, o: GeminiRequest, budgetMs: number): Promise<{ text: string; model: string; error: string; status: number }> {
  const deadline = Date.now() + budgetMs;
  const errors: string[] = [];
  let status = 502;
  for (const [i, model] of GEMINI_MODELS.entries()) {
    const left = deadline - Date.now();
    if (left < 3000) break;
    // Sonraki modele de zaman kalsın diye ilk modele sürenin en fazla %60'ı verilir
    const signal = AbortSignal.timeout(i < GEMINI_MODELS.length - 1 ? Math.round(left * 0.6) : left);
    const send = (thinking: boolean) => fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(o.system ? { systemInstruction: { parts: [{ text: o.system }] } } : {}),
        contents: [{ role: 'user', parts: o.parts }],
        generationConfig: {
          temperature: o.temperature,
          maxOutputTokens: o.maxTokens, // düşünme jetonları da bu sınıra dahil
          ...(o.json ? { responseMimeType: 'application/json' } : {}),
          ...(thinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
        },
      }),
      signal,
    });
    try {
      let res = await send(true);
      // düşünme ayarını tanımayan modelde ayarsız tekrar
      if (res.status === 400 && /thinking/i.test(await res.clone().text())) res = await send(false);
      if (!res.ok) {
        console.error('Gemini hata', model, res.status, (await res.text()).slice(0, 400));
        errors.push(`${model}: HTTP ${res.status}`);
        status = res.status === 429 || res.status === 503 ? res.status : 502;
        continue;
      }
      const data = await res.json();
      const cand = data.candidates?.[0];
      const text = (cand?.content?.parts ?? [])
        .filter((p: Record<string, unknown>) => !p.thought && typeof p.text === 'string')
        .map((p: Record<string, unknown>) => p.text).join('').trim();
      if (text && cand.finishReason !== 'MAX_TOKENS') return { text, model, error: '', status: 200 };
      const why = cand?.finishReason || data.promptFeedback?.blockReason || 'boş cevap';
      console.error('Gemini eksik cevap', model, why);
      errors.push(`${model}: ${why}`);
      status = 502;
    } catch (e) {
      console.error('Gemini ulaşılamadı', model, String(e));
      errors.push(`${model}: ${signal.aborted ? 'zaman aşımı' : 'bağlantı hatası'}`);
      status = signal.aborted ? 504 : 502;
    }
  }
  return { text: '', model: '', error: errors.join(' · '), status };
}

const TRANSCRIBE_COST = 3;
const TRANSCRIBE_PROMPT = `Transcribe this audio exactly as spoken. The speaker is a learner of English taking a mock IELTS Speaking test.
Rules:
- Write VERBATIM: keep fillers (um, er, uh, hmm), repetitions, false starts, self-corrections and incomplete sentences. Do NOT clean up, summarise or reorder.
- Do NOT correct grammar, vocabulary or pronunciation mistakes: write the words the speaker actually said, even when they are wrong.
- Use simple sentence punctuation and capital letters. Mark a long silence (over about 3 seconds) as "[pause]". Mark unclear words as "[unclear]". Do not invent words.
- Output only the transcript, in English, with no commentary, labels or quotation marks. If there is no speech, output nothing.`;

async function transcribeSpeech(
  body: Record<string, unknown>,
  useQuota: (units: number) => Promise<Response | null>,
  reply: (b: unknown, status?: number) => Response,
): Promise<Response> {
  const apiKey = Deno.env.get('GEMINI_API_KEY');
  if (!apiKey) return reply({ error: 'Sunucuda GEMINI_API_KEY tanımlı değil.' }, 500);
  const audio = typeof body.audio === 'string' ? body.audio : '';
  const mime = String(body.mime ?? '').split(';')[0].trim().toLowerCase();
  if (!audio || audio.length > 4_000_000 || !/^[A-Za-z0-9+/=]+$/.test(audio)) return reply({ error: 'Ses kaydı geçersiz ya da çok büyük.' }, 400);
  if (!['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'].includes(mime)) return reply({ error: 'Ses biçimi desteklenmiyor.' }, 400);
  const question = str(body.q, 300);
  const quota = await useQuota(TRANSCRIBE_COST);
  if (quota) return quota;

  const started = Date.now();
  let lastStatus = 502;
  for (const model of GEMINI_MODELS) {
    const left = 100_000 - (Date.now() - started);
    if (left < 8000) break;
    let res: Response;
    try {
      res = await fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { inline_data: { mime_type: mime, data: audio } },
              { text: `${TRANSCRIBE_PROMPT}${question ? `\n\n(Context only, do not include it: the examiner's question was "${question}")` : ''}` },
            ],
          }],
          generationConfig: { temperature: 0, maxOutputTokens: 3000 },
        }),
        signal: AbortSignal.timeout(Math.min(left, model === GEMINI_MODELS[0] && GEMINI_MODELS.length > 1 ? 60_000 : left)),
      });
    } catch {
      lastStatus = 504;
      continue;
    }
    if (!res.ok) {
      console.error('Gemini transcribe hata', model, res.status, (await res.text()).slice(0, 400));
      lastStatus = res.status === 429 || res.status === 503 ? res.status : 502;
      continue;
    }
    const data = await res.json();
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .filter((p: Record<string, unknown>) => !p.thought && typeof p.text === 'string')
      .map((p: Record<string, unknown>) => p.text).join('').trim();
    return reply({ text: text.slice(0, 8000), model });
  }
  const msg = lastStatus === 429 ? 'Gemini kotası doldu ya da servis yoğun. Biraz sonra tekrar dene.'
    : lastStatus === 504 ? 'Yazıya çevirme zamanında bitmedi. Tekrar dene.' : 'Yazıya çevirme servisine ulaşılamadı.';
  return reply({ error: msg }, lastStatus === 504 || lastStatus === 429 || lastStatus === 503 ? lastStatus : 502);
}
