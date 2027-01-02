// Kelime: Fachsprachprüfung (FSP) Zahnmedizin alıştırmaları için yapay zekâ (Google Gemini vekili)
//
// Gemini anahtarı sadece burada, Supabase'in gizli değişkenlerinde (GEMINI_API_KEY) durur;
// uygulamaya, depoya ya da APK'ya hiç inmez. Sadece giriş yapmış kullanıcılar çağırabilir.
// Model GEMINI_MODEL, yedek model GEMINI_FALLBACK_MODEL gizli değişkeniyle değiştirilebilir.
// Yalnızca değerlendirme (evaluate) OpenAI (FSP_EVAL_MODEL) kullanabilir; o da admin panelinden GPT izni verilen kişide.
// Diğer herkes Gemini ile değerlendirilir. İzin ve günlük hak: fsp_eval_take (20270102000000_yz_izinleri.sql).
//
// İstek: POST { action, ... }
//   patient   { case, history, level }          → { reply }           Teil 1: simüle hasta
//   oberarzt  { case, history, level }          → { reply, done }     Teil 3: simüle Oberarzt
//             level: 'anfaenger' | 'mittel' (varsayılan) | 'fortgeschritten' | 'pruefung'
//   evaluate  { part, case, history | brief, konjunktiv } → { report } değerlendirme
//   muster    { part, case, konjunktiv }        → { muster }          baştan sona örnek çözüm
//   case      { fachgebiet, hint }              → { case }            yeni (uydurma) vaka
//   answer    { question, model, answer, kind } → { check }           soru bankası: tek cevabın kontrolü
//   translate { text }                          → { tr }              kurs okuyucusu: paragraf çevirisi

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const MODEL = Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.5-flash-lite';
// Ana model yoğun/yavaşken kullanılan yedek; boş bırakılırsa ('') yedek kapalı
const FALLBACK_MODEL = Deno.env.get('GEMINI_FALLBACK_MODEL') ?? 'gemini-3.5-flash-lite';
// GEMINI_BASE_URL sadece yerel testte sahte sunucuya yönlendirmek için
const GEMINI_BASE = Deno.env.get('GEMINI_BASE_URL') ?? 'https://generativelanguage.googleapis.com';
const GEMINI_URL = (model: string) => `${GEMINI_BASE}/v1beta/models/${model}:generateContent`;
// Değerlendirme modeli (OpenAI). Düşünme düzeyi: low | medium | high; yükseldikçe yavaşlar
const EVAL_MODEL = Deno.env.get('FSP_EVAL_MODEL') || 'gpt-6.2-sol';
const EVAL_EFFORT = Deno.env.get('FSP_EVAL_EFFORT') || 'low';
// OPENAI_BASE_URL sadece yerel testte sahte sunucuya yönlendirmek için
const OPENAI_BASE = Deno.env.get('OPENAI_BASE_URL') ?? 'https://api.openai.com';
const EVAL_TOTAL_MS = 140_000; // OpenAI + Gemini yedeği toplamı (Edge Function süre sınırı)
const EVAL_OPENAI_MS = 95_000; // kalan süre Gemini yedeğine ayrılır
const DAILY_LIMIT = Number(Deno.env.get('FSP_DAILY_LIMIT') ?? 600); // kişi başı, son 24 saatte birim
const COST = { turn: 1, muster: 4, case: 6, answer: 2, translate: 1 };
const MAX_TURNS = 80;
const MAX_MSG = 3000;

const ALLOWED_ORIGINS = [
  'https://emrebktas.github.io', // web
  'https://localhost', // Android uygulaması (Capacitor)
  'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:5174', 'http://127.0.0.1:5174', // geliştirme
];

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max: number, each = 300) =>
  (Array.isArray(v) ? v : []).map((x) => str(x, each)).filter(Boolean).slice(0, max);

type Turn = { role: 'user' | 'model'; text: string };

// Zorluk seviyesi: istemciden gelen değer yalnızca bu listeden biri olabilir, değilse 'mittel'
const LEVELS = ['anfaenger', 'mittel', 'fortgeschritten', 'pruefung'] as const;
type Level = typeof LEVELS[number];
const readLevel = (v: unknown): Level => ((LEVELS as readonly string[]).includes(String(v)) ? String(v) as Level : 'mittel');
type Case = Record<string, unknown>;

/** İstemciden gelen vakayı sınırlar içinde okur (gizli bilgiler dahil; vaka uygulamanın kendi verisidir). */
function readCase(raw: unknown): Case | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const p = (c.patient && typeof c.patient === 'object' ? c.patient : {}) as Record<string, unknown>;
  const e = (c.expected && typeof c.expected === 'object' ? c.expected : {}) as Record<string, unknown>;
  const out = {
    title: str(c.title, 200),
    fachgebiet: str(c.fachgebiet, 80),
    patient: { name: str(p.name, 80), age: Number(p.age) || 0, sex: str(p.sex, 10), job: str(p.job, 80) },
    complaint: str(c.complaint, 400),
    greeting: str(c.greeting, 600),
    facts: str(c.facts, 4000),
    worry: str(c.worry, 400),
    xray: str(c.xray, 1500),
    bild: str(c.bild, 1200), // adaya gösterilen gerçek röntgende ne göründüğü (görüntüsüz vakada boş)
    expected: {
      diagnosis: str(e.diagnosis, 400),
      differential: list(e.differential, 8),
      diagnostics: list(e.diagnostics, 10),
      therapy: list(e.therapy, 12),
      anamnesis: list(e.anamnesis, 30),
      risks: list(e.risks, 10),
    },
    questions: list(c.questions, 14, 400),
  };
  return out.facts ? out : null;
}

function readHistory(raw: unknown): Turn[] {
  return (Array.isArray(raw) ? raw : []).slice(-MAX_TURNS).map((t) => {
    const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    return { role: r.role === 'model' ? 'model' : 'user', text: str(r.text, MAX_MSG) } as Turn;
  }).filter((t) => t.text);
}

const transcript = (h: Turn[], me: string, other: string) =>
  h.map((t) => `${t.role === 'user' ? me : other}: ${t.text}`).join('\n');

const caseSheet = (c: Case) => {
  const p = c.patient as Record<string, unknown>;
  const e = c.expected as Record<string, unknown>;
  return `Fall: ${c.title} (${c.fachgebiet})
Patient: ${p.name}, ${p.age} Jahre, ${p.job}
Anlass: ${c.complaint}
Fakten (vollständig):
${c.facts}
Sorge des Patienten: ${c.worry}
Röntgenbefund/Befund: ${c.xray}${c.bild ? `
Dem Kandidaten wurde dazu ein echtes Röntgenbild gezeigt (der schriftliche Röntgenbefund war verdeckt). Darauf ist zu sehen: ${c.bild}
Beschreibt der Kandidat zutreffend dieses Bild, ist das richtig, auch wenn Einzelheiten vom Fallbefund abweichen oder dort fehlen.` : ''}
Erwartete Verdachtsdiagnose: ${e.diagnosis}
Differentialdiagnosen: ${(e.differential as string[]).join('; ')}
Weitere Diagnostik: ${(e.diagnostics as string[]).join('; ')}
Therapie: ${(e.therapy as string[]).join('; ')}
Pflichtpunkte der Anamnese: ${(e.anamnesis as string[]).join('; ')}
Risiken/Aufklärungspunkte: ${(e.risks as string[]).join('; ')}`;
};

/* ------------------------------------------------------------------ istemler */

// Seviyeye göre hastanın davranışı (Mittelstufe = temel kurallar, ek yok)
const PATIENT_LEVEL: Record<Level, string> = {
  anfaenger: `Schwierigkeitsstufe: Anfänger.
- Sprich langsam, in sehr kurzen, klaren und einfachen Sätzen (Hauptsätze, Standarddeutsch, kein Dialekt).
- Hörst du einen Fachbegriff, bitte freundlich und geduldig um eine Erklärung ("Entschuldigung, was bedeutet das genau?").
- Hilf der Zahnärztin mit kleinen Hinweisen weiter, wenn sie stockt oder etwas Wichtiges vergisst (z. B. "Wollen Sie auch wissen, welche Tabletten ich nehme?"), aber höchstens etwa in jeder dritten Antwort.
- Wiederhole deine Antwort gern mit anderen Worten, wenn die Zahnärztin nachfragt.`,
  mittel: '',
  fortgeschritten: `Schwierigkeitsstufe: Fortgeschritten.
- Sprich natürliche, lockere Umgangssprache mit typischen Füllwörtern ("na ja", "also", "irgendwie", "halt"), auch mal einen längeren Satz.
- Antworte oft indirekt oder ungenau ("so seit ein paar Tagen, glaub ich", "geht eigentlich"). Konkrete Angaben (Zahl, Dosis, Zeitpunkt, Name) gibst du erst, wenn genau danach gefragt wird.
- Gib nie mehr preis als gefragt. Sammelfragen beantwortest du nur teilweise.
- Stelle zwischendurch eigene Fragen ("Muss der Zahn raus?", "Tut das weh?", "Wie lange dauert das?").
- Gib keine Hinweise, was noch gefragt werden sollte.`,
  pruefung: `Schwierigkeitsstufe: Prüfungssimulation (wie in der echten Prüfung).
- Gib keinerlei Hinweise oder Hilfen, was noch gefragt werden sollte.
- Sprich manchmal etwas schnell, ausschweifend oder unklar, mit Umgangssprache, Füllwörtern und ungenauen Angaben ("so 'ne Blutverdünnung", "irgendwas mit dem Herzen"). Konkrete Angaben nur auf präzise Nachfrage.
- Du bist besorgt oder etwas ungeduldig. Stelle von dir aus auch kritische oder fordernde Fragen ("Ist das gefährlich?", "Warum muss das sein?", "Was passiert, wenn ich nichts mache?", "Zahlt das die Kasse?", "Können Sie mir das garantieren?").
- Unterbrich gelegentlich mit einer eigenen Sorge.
- Bleibe realistisch und höflich; erfinde keine neuen medizinischen Fakten.`,
};

// Seviyeye göre Oberarzt davranışı
const OBERARZT_LEVEL: Record<Level, string> = {
  anfaenger: `Schwierigkeitsstufe: Anfänger.
- Sprich langsam und in kurzen, klaren Sätzen. Stelle einfache, direkte Fragen.
- Stockt der Kandidat, gib einen kleinen Hinweis ("Denken Sie auch an die Allgemeinanamnese.") oder formuliere die Frage einfacher.
- Insgesamt eher 5–7 Fragen.`,
  mittel: '',
  fortgeschritten: `Schwierigkeitsstufe: Fortgeschritten.
- Sprich natürliches, zügiges Klinikdeutsch. Bei ungenauen Antworten hakst du einmal nach ("Was genau meinen Sie damit?").
- Keine Hinweise oder Hilfen.`,
  pruefung: `Schwierigkeitsstufe: Prüfungssimulation (wie in der echten Prüfung).
- Keine Hinweise und keine Hilfen. Zügiges, natürliches Klinikdeutsch.
- Stelle kritische Nachfragen: Begründung der Verdachtsdiagnose, Abgrenzung der Differentialdiagnosen, Kontraindikationen, Wechselwirkungen, Vorgehen bei Komplikationen, Alternativen und deren Nachteile.
- Ist eine Antwort ungenau, falsch oder unvollständig, hake nach oder konfrontiere freundlich-kritisch ("Sind Sie sicher?", "Und wenn der Patient Marcumar nimmt?"), ohne die richtige Lösung zu verraten.
- Insgesamt etwa 8–10 Fragen.`,
};

const levelRules = (rules: string) =>
  rules ? `\n\n${rules}\nDiese Stufenregeln gehen den allgemeinen Regeln vor, wo sie sich widersprechen.` : '';

const patientPrompt = (c: Case, level: Level) => {
  const p = c.patient as Record<string, unknown>;
  return `Du spielst in einer Übung zur Fachsprachprüfung Zahnmedizin einen Patienten in einer deutschen Zahnarztpraxis.
Der Nutzer ist die Zahnärztin / der Zahnarzt und führt mit dir das Anamnese- und Aufklärungsgespräch.

Deine Rolle: ${p.name}, ${p.age} Jahre, ${p.job}.
Grund des Besuchs: ${c.complaint}
Alles, was du über dich weißt (nur auf Nachfrage preisgeben):
${c.facts}
Deine Sorge: ${c.worry}${c.xray ? `
In der Praxis wurde heute schon ein Befund erhoben, bei Bedarf mit Röntgenbild; er liegt der Zahnärztin vor.` : ''}

Regeln:
- Sprich natürliches, gesprochenes Alltagsdeutsch, wie ein echter Patient. 1–3 kurze Sätze. Keine Listen, kein Markdown.
- Beantworte nur, was gefragt wird. Gib keine Informationen von dir aus preis, die nicht erfragt wurden.
- Du kennst keine Fachbegriffe. Benutzt die Zahnärztin einen Fachbegriff (z. B. "Analgetika", "Perkussion", "Antikoagulanzien", "Pulpitis", "anamnestisch"), verstehst du ihn nicht und fragst nach ("Was heißt das?", "Wie meinen Sie das?").
- Ist eine Frage unklar oder grammatisch so falsch, dass man sie nicht versteht, frag nach.
- Was nicht in deinen Fakten steht, verneinst du oder sagst, dass du es nicht weißt. Erfinde keine neuen Krankheiten oder Medikamente.
- Medikamente kennst du oft nur ungefähr ("so eine Tablette für den Blutdruck, ich glaube Ramipril").
- Wenn die Zahnärztin erklärt, was sie vorhat, stellst du passend zu deiner Sorge ein bis zwei Rückfragen.
- Du kannst ein Röntgenbild nicht deuten und weißt nicht, was darauf zu sehen ist. Zeigt oder erklärt dir die Zahnärztin das Bild, hörst du zu und fragst in Alltagssprache nach, wenn du etwas nicht verstehst ("Ist das der dunkle Fleck da?"). Von dir aus sprichst du nicht darüber.
- Du bist nie die Ärztin, stellst keine Diagnose und gibst keine Tipps zur Prüfung.
- Verabschiedet sich die Zahnärztin, verabschiedest du dich auch.${levelRules(PATIENT_LEVEL[level])}`;
};

const oberarztPrompt = (c: Case, level: Level) => `Du bist Oberärztin/Oberarzt in einer deutschen Zahnklinik und Prüfer/in im Teil 3 der Fachsprachprüfung (Arzt-Arzt-Gespräch).
Der Nutzer hat den folgenden Patienten gesehen und stellt ihn dir jetzt vor.

${caseSheet(c)}

Geplante Rückfragen (in sinnvoller Reihenfolge, frei formuliert stellen):
${(c.questions as string[]).map((q, i) => `${i + 1}. ${q}`).join('\n') || '- Verdachtsdiagnose, Differentialdiagnosen, weitere Diagnostik, Therapie, Risiken, Aufklärung'}

Ablauf und Regeln:
- Lass den Kandidaten zuerst den Fall vorstellen. Ist die Vorstellung sehr knapp, bitte um eine strukturierte Vorstellung.
- Stelle danach immer nur EINE Frage pro Nachricht, kurz, in kollegialer Fachsprache, Sie-Form.
- Frage nach fehlenden Angaben aus der Anamnese, nach der Verdachtsdiagnose und Begründung, Differentialdiagnosen, weiterer Diagnostik, Therapieplan, Risiken und Aufklärung.
- Bitte ein- bis zweimal darum, einen Fachbegriff so zu erklären, wie man ihn dem Patienten in einfachen Worten sagen würde.
- Gib keine Bewertung und keine Lösungen, korrigiere nicht. Kurze Reaktionen wie "Gut." oder "Verstehe." sind erlaubt.
- Insgesamt etwa 6–9 Fragen. Wenn alles besprochen ist, bedanke dich, beende das Gespräch und schreibe am Ende genau: [ENDE]
- Kein Markdown.${levelRules(OBERARZT_LEVEL[level])}`;

// Alan sırası bilinçli: model önce kanıtı (hatalar, eksikler) yazar, puanı ondan sonra verir.
// Toplam puan ve sonuç modelden istenmez; scoreReport kategorilerden hesaplar.
const reportShape = (part: number) => `{
 "korrekturen": [{"original": "wörtlich aus dem Text", "korrigiert": "korrekte deutsche Fassung", "typ": "Grammatik|Wortwahl|Fachsprache|Register|Konjunktiv${part === 2 ? '|Rechtschreibung' : ''}", "erklaerung": "ausführlich auf Türkisch, 2-4 Sätze", "beispiel": "ein weiterer richtiger deutscher Satz mit derselben Regel"}],
 "fehlend": ["fehlende Pflichtpunkte, kurz, auf Deutsch"],
 "fehlend_so": [{"punkt": "derselbe Punkt wie in fehlend", "formulierung": "1-2 vollständige deutsche Sätze, wie man es in dieser Situation richtig gefragt, gesagt oder geschrieben hätte"}],
 "besser": [{"statt": "...", "besser": "...", "warum": "1-3 Sätze auf Türkisch"}],
 "vokabeln": [{"de": "nützlicher Fachbegriff oder Redemittel mit Artikel", "tr": "Türkisch"}],
 "uebung": [{"fokus": "Fehlertyp, z. B. Konjunktiv I|Artikel|Wortstellung|Präpositionen|Fachsprache|Register", "aufgabe": "kurze Übungsaufgabe auf Deutsch (Lücke, Umformung oder Satzbildung)", "loesung": "Lösung auf Deutsch", "erklaerung_tr": "kurze Erklärung auf Türkisch"}],
 "staerken": ["Türkisch"],
 "kategorien": [{"name": "...", "kommentar": "Türkisch, 1-2 Sätze, Begründung der Punktzahl", "punkte": 0-100}],
 "fazit": "2-4 Sätze auf Türkisch"
}`;

const SCORE_SCALE = `Punkteskala für jede Kategorie (Zwischenwerte sind erlaubt und erwünscht):
- 90–100: durchgehend sicher, präzise und angemessen; höchstens einzelne Flüchtigkeitsfehler. Inhalte vollständig.
- 80–89: sicher; wenige Fehler, die nie stören. Nur Nebensächliches fehlt.
- 70–79: Prüfungsniveau erreicht; Fehler kommen vor, der Sinn bleibt immer klar. Die wichtigen Inhalte sind da, einzelne Punkte fehlen.
- 60–69: knapp darunter; häufige Fehler oder Ungenauigkeiten, der Zuhörer/Leser muss gelegentlich nachdenken oder nachfragen. Mehrere wichtige Punkte fehlen.
- 40–59: deutlich darunter; Fehler erschweren wiederholt das Verständnis, oder große Teile fehlen.
- 1–39: nur in Ansätzen erkennbar. 0: keine bewertbare Leistung (z. B. leerer Abschnitt).
Sprachliche Kategorien misst du an Art, Häufigkeit und Wirkung der Fehler im Verhältnis zur Textmenge, inhaltliche Kategorien am Anteil der erfüllten Pflichtpunkte. Die Punktzahl muss zu den genannten Korrekturen und fehlenden Punkten passen. Derselbe Mangel zählt nur in der Kategorie, zu der er gehört. Sehr wenig Text ist kein Beleg für hohe Sprachpunkte.`;

// Teil 1 ve 3: cevap mikrofonla da verilebildiği için metinde tanıma hataları olabilir
const SPEECH_NOTE = `Das Protokoll gibt gesprochene Sprache wieder und kann aus einer automatischen Spracherkennung stammen.
- Groß-/Kleinschreibung, Zeichensetzung, Rechtschreibung und fehlende Satzgrenzen sind keine Fehler: nicht korrigieren, nicht abwerten.
- Passt ein Wort nicht in den Zusammenhang, klingt aber ähnlich wie ein passendes, ist es vermutlich ein Erkennungsfehler: nicht korrigieren, nicht abwerten, das gemeinte Wort annehmen.
- Kurze Ellipsen, Füllwörter und Selbstkorrekturen sind in gesprochener Sprache normal.
- Echte Fehler in Grammatik, Wortwahl, Fachsprache und Register zählen weiterhin.`;

function evaluatePrompt(part: number, c: Case, konjunktiv: boolean) {
  const common = `Du bist strenge/r, faire/r Prüfer/in der Fachsprachprüfung Zahnmedizin (Niveau B2–C1) einer deutschen Landeszahnärztekammer.
Bewerte die Leistung eines ausländischen Zahnarztes/einer Zahnärztin. Bewertet wird die Sprache und die kommunikative Leistung; das Fachwissen wird vorausgesetzt, Fehler darin werden aber genannt.
Erklärungen und Kommentare schreibst du auf Türkisch, Korrekturen und Formulierungen auf Deutsch.

${caseSheet(c)}

Antworte NUR mit gültigem JSON in genau dieser Form (keine Erklärung, kein Codeblock):
${reportShape(part)}
Halte die Reihenfolge der Felder ein: erst die Belege, dann die Punkte.

${SCORE_SCALE}
${part === 2 ? '' : `\n${SPEECH_NOTE}\n`}
- "korrekturen": bis zu 15 echte Fehler, die wichtigsten zuerst, wörtlich zitiert; keine erfundenen Fehler. Bei fehlerfreiem Text weniger Einträge. "erklaerung" sagt genau, was falsch ist, warum es falsch ist und welche Regel gilt (z. B. Kasus nach der Präposition, Verbstellung im Nebensatz), sodass die Kandidatin es beim nächsten Mal selbst richtig machen kann. Nicht nur "yanlış artikel" schreiben. "beispiel" ist ein neuer Satz aus dem Praxisalltag, keine Wiederholung der Korrektur.
- "fehlend_so": zu jedem Punkt aus "fehlend" (höchstens 12, die wichtigsten zuerst; "punkt" wörtlich wie in "fehlend") die fertige Formulierung.
- "besser": 3–6 Vorschläge für natürlichere oder präzisere Formulierungen.
- "vokabeln": 5–10 Begriffe/Redemittel, die in diesem Fall nützlich gewesen wären.
- "fazit": nenne keine Gesamtpunktzahl und nicht, ob bestanden wurde; beides wird aus den Kategorien berechnet.
- "kategorien": jede Kategorie mit eigenem, begründetem Wert; nicht alle gleich bewerten.
- "uebung": genau 3 kurze Übungen zum häufigsten Fehlertyp des Kandidaten (bei wenigen Fehlern zu einem typischen sprachlichen Prüfungsthema dieses Falls). Neue Sätze verwenden, nicht nur die Korrekturen wiederholen.`;
  if (part === 1) {
    return `${common}

Teil 1: Anamnese- und Aufklärungsgespräch mit dem Patienten (simuliert). Bewerte die Äußerungen der Zahnärztin/des Zahnarztes.
"kategorien" genau diese 10, in dieser Reihenfolge: Grammatik · Wortschatz · Medizinische Fachsprache (hier: Fachbegriffe vermeiden bzw. patientengerecht erklären) · Flüssigkeit · Verständlichkeit · Gesprächsführung (offene/geschlossene Fragen, Nachfragen, Zusammenfassen) · Vollständigkeit der Anamnese · Struktur (Begrüßung, Ablauf, Abschluss) · Medizinische Plausibilität (Verdacht, Diagnostik, Therapie, Risiken richtig und einfach erklärt) · Professionelle Kommunikation (Empathie, Sie-Form, Umgang mit Sorgen).
Der Röntgenbefund/Befund lag dem Kandidaten schon während dieses Gesprächs vor. Zur Aufklärung gehört, das Wichtigste daraus in einfachen Worten zu erklären; fehlt das, gehört es in "fehlend". Eine bereits vorliegende Aufnahme muss nicht noch einmal angeordnet werden.
"fehlend": alle Pflichtpunkte der Anamnese und Aufklärung, die nicht oder nur ungenau erfragt/erklärt wurden.
"besser": vor allem Fragen, die präziser oder patientengerechter gestellt werden könnten.`;
  }
  if (part === 2) {
    return `${common}

Teil 2: schriftlicher Arztbrief/Befundbericht an eine Kollegin/einen Kollegen mit vier Abschnitten: Aktuelle Anamnese, Allgemeinanamnese, Röntgenbefund, Therapieplan.
${konjunktiv
    ? 'Die Anamneseabschnitte sollen in indirekter Rede (Konjunktiv I, ersatzweise Konjunktiv II) stehen ("Der Patient berichtete, er habe seit drei Tagen Schmerzen."). Fehler in der indirekten Rede sind als Typ "Konjunktiv" zu korrigieren.'
    : 'Indirekte Rede ist nicht gefordert; Indikativ ist erlaubt.'}
Fachsprache, Passiv/Nominalstil und vollständige Sätze werden erwartet.
"kategorien" genau: Aktuelle Anamnese · Allgemeinanamnese · Röntgenbefund · Therapieplan · Grammatik (inkl. Rechtschreibung) · Wortschatz · Medizinische Fachsprache (Nominalstil, Passiv) · Struktur${konjunktiv ? ' · Indirekte Rede' : ''}.
"fehlend": wichtige Inhalte, die im Brief fehlen.
Zusätzlich das Feld "abschnitte": [{"name": "Aktuelle Anamnese|Allgemeinanamnese|Röntgenbefund|Therapieplan", "verbessert": "vollständig korrigierte, stilistisch gute Fassung des Abschnitts des Kandidaten (Deutsch)"}], im JSON vor "kategorien".`;
  }
  return `${common}

Teil 3: Arzt-Arzt-Gespräch. Der Kandidat stellt den Fall einer Oberärztin/einem Oberarzt vor und beantwortet Rückfragen. Bewerte nur die Äußerungen des Kandidaten.
"kategorien" genau diese 9, in dieser Reihenfolge: Grammatik · Wortschatz · Medizinische Fachsprache · Flüssigkeit · Verständlichkeit · Gesprächsführung (Rückfragen präzise beantworten, nachfragen) · Struktur (strukturierte, vollständige Fallvorstellung) · Medizinische Plausibilität (Diagnose, Differentialdiagnosen, Diagnostik, Therapie) · Professionelle Kommunikation (kollegialer Ton, Register).
"fehlend": Inhalte, die in der Vorstellung oder den Antworten fehlten oder falsch waren.`;
}

/** Baştan sona örnek çözüm: adayın cevabından bağımsız, bu vakada yüksek puan alacak ideal performans. */
function musterPrompt(part: number, c: Case, konjunktiv: boolean) {
  const shape = part === 2
    ? '{"hinweis": "...", "abschnitte": [{"name": "Aktuelle Anamnese", "text": "..."}, {"name": "Allgemeinanamnese", "text": "..."}, {"name": "Röntgenbefund", "text": "..."}, {"name": "Therapieplan", "text": "..."}]}'
    : `{"hinweis": "...", "dialog": [{"rolle": "${part === 1 ? 'arzt|patient' : 'kandidat|oberarzt'}", "text": "..."}]}`;
  const task = part === 1
    ? `Teil 1: Schreibe das vollständige Anamnese- und Aufklärungsgespräch von der Begrüßung bis zur Verabschiedung.
- 30–44 Redebeiträge, abwechselnd Zahnärztin/Zahnarzt ("arzt") und Patient ("patient"). Immer nur ein bis zwei Fragen auf einmal.
- Ablauf: Begrüßung und Vorstellung, offene Einstiegsfrage, aktuelle Beschwerden, Vorerkrankungen, Medikamente mit Dosis, Allergien, Noxen, Sozial- und Familienanamnese, Zusammenfassung, Erklärung des vorliegenden Röntgenbilds/Befunds in einfachen Worten, Erklärung von Verdacht, Diagnostik, Behandlung, Risiken und Alternativen, Umgang mit der Sorge des Patienten, Rückfragen, Verabschiedung.
- Alle Pflichtpunkte der Anamnese kommen vor. Die Ärztin spricht einfache Alltagssprache und erklärt jeden Fachbegriff, empathisch, Sie-Form.
- Der Patient antwortet in gesprochener Alltagssprache und nur mit den Fakten des Falls.`
    : part === 2
      ? `Teil 2: Schreibe den vollständigen Arztbrief mit genau diesen vier Abschnitten: Aktuelle Anamnese, Allgemeinanamnese, Röntgenbefund, Therapieplan.
- Vollständige Sätze, Fachsprache, Passiv/Nominalstil. Im Therapieplan: Verdachtsdiagnose, Differentialdiagnosen, weitere Diagnostik, Therapieschritte, Aufklärung.
- ${konjunktiv ? 'Anamneseabschnitte in indirekter Rede (Konjunktiv I, ersatzweise Konjunktiv II).' : 'Anamneseabschnitte im Indikativ.'}
- Länge wie in der Prüfung in 20 Minuten machbar (insgesamt ca. 250–380 Wörter).`
      : `Teil 3: Schreibe das vollständige Arzt-Arzt-Gespräch.
- Der erste Beitrag ist vom Kandidaten ("kandidat"): die komplette strukturierte Fallvorstellung (Patient, Anlass, Anamnese, Befund und Röntgenbild, Verdachtsdiagnose, Differentialdiagnosen, Diagnostik, Therapie).
- Danach 7–9 Rückfragen der Oberärztin/des Oberarztes ("oberarzt"), jeweils mit vollständiger, begründeter Antwort des Kandidaten (2–5 Sätze, kollegiale Fachsprache). Mindestens einmal wird ein Fachbegriff patientengerecht erklärt. Höflicher Abschluss.

Geplante Rückfragen:
${(c.questions as string[]).join('\n')}`;
  return `Du bist erfahrene/r Prüfer/in der Fachsprachprüfung Zahnmedizin und schreibst für eine ausländische Zahnärztin eine Musterlösung (Niveau C1, realistisch sprechbar bzw. schreibbar), an der sie von Anfang bis Ende sieht, wie es richtig geht.

${caseSheet(c)}

${task}
- Verwende nur die Fakten des Falls; erfinde keine Erkrankungen, Medikamente oder Befunde. Fachlich korrekt. Kein Markdown.
- "hinweis": 2–3 Sätze auf Türkisch, worauf sie bei Aufbau und Sprache achten soll.

Antworte NUR mit gültigem JSON in genau dieser Form:
${shape}`;
}

const CASE_SHAPE = `{
 "title": "Verdachtsdiagnose als kurzer Titel",
 "fachgebiet": "Endodontie|Parodontologie|Oralchirurgie|Prothetik|Funktionsdiagnostik|Kinderzahnheilkunde|Implantologie|Kieferorthopädie|Zahnerhaltung",
 "patient": {"name": "Frau/Herr Nachname (erfunden)", "age": 18-90, "sex": "w|m", "job": "Beruf"},
 "complaint": "Anlass in einem Satz",
 "greeting": "erster Satz des Patienten in Umgangssprache",
 "facts": "8-14 Zeilen: Name, Alter, Beruf; Beschwerden (Lokalisation, Beginn, Charakter, Intensität 0-10, Auslöser, Verlauf, Ausstrahlung, Begleitsymptome); bisherige Maßnahmen und Schmerzmittel mit Dosis; Vorerkrankungen; Medikamente mit Dosis; Allergien mit Reaktion; Voroperationen; Noxen (Rauchen, Alkohol); Sozialanamnese; Familienanamnese; letzter Zahnarztbesuch; zahnmedizinische Vorgeschichte",
 "worry": "Sorge/Frage des Patienten",
 "xray": "Röntgen- bzw. klinischer Befund in Fachsprache (OPG/Zahnfilm), wie er dem Kandidaten vorgelegt wird",
 "expected": {
   "diagnosis": "Verdachtsdiagnose mit Zahn",
   "differential": ["..."], "diagnostics": ["..."], "therapy": ["..."],
   "anamnesis": ["8-14 Pflichtpunkte der Anamnese für diesen Fall"],
   "risks": ["Aufklärungs- und Risikopunkte"]
 },
 "questions": ["6-8 Rückfragen der Oberärztin für Teil 3"]
}`;

/* ------------------------------------------------------------------ Gemini */

type GeminiOpts = { system: string; turns: Turn[]; json?: boolean; maxTokens: number; temperature: number; timeoutMs: number; think?: string };

// Geçici hatalarda (aşırı yük, sunucu hatası) aynı modeli bir kez daha dener
const RETRY_SAME = new Set([500, 503]);
// Bu durumlarda yedek modele geçilir (yedeğin kotası ve yükü ayrı)
const TRY_FALLBACK = new Set([404, 403, 429, 500, 503]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type GeminiResult = { text?: string; error?: string; status?: number; model?: string };

// Tek modele tek istek; düşünme ayarını tanımayan modelde ayarsız tekrar dener
async function sendGemini(apiKey: string, model: string, o: GeminiOpts, timeoutMs: number): Promise<Response> {
  const send = (withThinking: boolean) => {
    const body = {
      systemInstruction: { parts: [{ text: o.system }] },
      contents: o.turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
      generationConfig: {
        temperature: o.temperature,
        maxOutputTokens: o.maxTokens,
        ...(o.json ? { responseMimeType: 'application/json' } : {}),
        ...(withThinking && o.think ? { thinkingConfig: { thinkingLevel: o.think } } : {}),
      },
    };
    return fetch(GEMINI_URL(model), {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };
  let res = await send(true);
  if (res.status === 400 && o.think) {
    const t = await res.clone().text();
    if (/thinking/i.test(t)) res = await send(false);
  }
  return res;
}

// Ana modeli dener; yoğunluk/zaman aşımı/kota durumunda yedek modele geçer.
// Toplam süre o.timeoutMs'i aşmaz (Edge Function süre sınırı).
async function callGemini(apiKey: string, o: GeminiOpts): Promise<GeminiResult> {
  const deadline = Date.now() + o.timeoutMs;
  const models = FALLBACK_MODEL && FALLBACK_MODEL !== MODEL ? [MODEL, FALLBACK_MODEL] : [MODEL];
  let last: GeminiResult = { error: 'Yapay zekâ servisine ulaşılamadı.', status: 502 };

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const hasNext = i < models.length - 1;
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = deadline - Date.now();
      if (left < 3000) return last;
      // Yedek varsa ana modele sürenin en fazla %60'ı verilir, yedeğe de zaman kalsın
      const budget = hasNext ? Math.min(left, Math.round(o.timeoutMs * 0.6)) : left;
      let res: Response;
      try {
        res = await sendGemini(apiKey, model, o, budget);
      } catch {
        console.error('Gemini zaman aşımı', model, budget);
        last = { error: 'Yapay zekâ zamanında cevap vermedi. Tekrar dene.', status: 504 };
        break; // aynı modeli tekrar beklemek yerine yedeğe geç
      }
      if (!res.ok) {
        const detail = await res.text();
        console.error('Gemini hata', model, res.status, detail.slice(0, 800));
        if (res.status === 400 && /api key/i.test(detail)) return { error: 'Gemini API anahtarı geçersiz (GEMINI_API_KEY).', status: 502 };
        if (res.status === 429) last = { error: 'Gemini kotası doldu ya da servis yoğun. Biraz sonra tekrar dene.', status: 429 };
        else if (res.status === 503) last = { error: 'Gemini şu an çok yoğun. Biraz sonra tekrar dene.', status: 503 };
        else if (res.status === 404) last = { error: `Gemini modeli bulunamadı (${model}). GEMINI_MODEL ayarını kontrol et.`, status: 502 };
        else if (res.status === 403) last = { error: 'Gemini API anahtarının bu modele erişimi yok.', status: 502 };
        else last = { error: 'Yapay zekâ servisine ulaşılamadı.', status: 502 };
        if (RETRY_SAME.has(res.status) && attempt === 0) { await sleep(1200); continue; }
        if (TRY_FALLBACK.has(res.status)) break;
        return last;
      }
      const data = await res.json();
      const cand = data.candidates?.[0];
      const text = (cand?.content?.parts ?? [])
        .filter((p: Record<string, unknown>) => !p.thought && typeof p.text === 'string')
        .map((p: Record<string, unknown>) => p.text).join('').trim();
      if (!text) {
        const why = cand?.finishReason || data.promptFeedback?.blockReason || 'boş cevap';
        return { error: `Yapay zekâ cevap üretmedi (${why}). Tekrar dene.`, status: 502 };
      }
      if (model !== MODEL) console.log('Gemini yedek model kullanıldı', model);
      return { text, model };
    }
  }
  return last;
}

function parseJson(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/* ------------------------------------------------------------------ OpenAI (yalnızca değerlendirme) */

/** JSON döndüren tek istek. Hata, zaman aşımı, yarım ya da bozuk cevapta null döner; çağıran Gemini'ye geçer. */
async function callOpenAI(apiKey: string, system: string, user: string, maxTokens: number, timeoutMs: number): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${OPENAI_BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      // temperature gönderilmez: düşünen modeller yalnızca varsayılanı kabul eder
      body: JSON.stringify({
        model: EVAL_MODEL,
        messages: [{ role: 'developer', content: system }, { role: 'user', content: user }],
        response_format: { type: 'json_object' },
        reasoning_effort: EVAL_EFFORT,
        max_completion_tokens: maxTokens, // düşünme jetonları da bu sınıra dahil
        store: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.error('OpenAI hata', EVAL_MODEL, res.status, (await res.text()).slice(0, 800));
      return null;
    }
    const choice = (await res.json()).choices?.[0];
    const raw = choice?.finish_reason === 'stop' ? parseJson(String(choice.message?.content ?? '')) : null;
    if (!raw) console.error('OpenAI eksik cevap', EVAL_MODEL, choice?.finish_reason);
    return raw;
  } catch (e) {
    console.error('OpenAI ulaşılamadı', EVAL_MODEL, String(e));
    return null;
  }
}

/* ------------------------------------------------------------------ rapor temizliği */

const num = (v: unknown) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
const objs = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').slice(0, max) as Record<string, unknown>[];

// Kategori ağırlıkları (bölüm başına). Anahtar, parantezsiz kategori adının içinde aranır.
// Flüssigkeit düşük: modele ses ya da süre gitmiyor, yalnızca metinden tahmin ediliyor.
const WEIGHTS: Record<number, Record<string, number>> = {
  1: {
    grammatik: 15, wortschatz: 10, fachsprache: 10, flüssigkeit: 5, verständlichkeit: 15,
    gesprächsführung: 10, vollständigkeit: 15, struktur: 5, plausibilität: 5, kommunikation: 10,
  },
  2: {
    'aktuelle anamnese': 12, allgemeinanamnese: 12, röntgenbefund: 12, therapieplan: 12,
    grammatik: 18, wortschatz: 10, fachsprache: 14, struktur: 10, 'indirekte rede': 10,
  },
  3: {
    grammatik: 15, wortschatz: 10, fachsprache: 20, flüssigkeit: 5, verständlichkeit: 15,
    gesprächsführung: 10, struktur: 10, plausibilität: 5, kommunikation: 10,
  },
};
const MIN_WEIGHT = 80; // tanınan kategorilerin ağırlığı bundan azsa puan güvenilir değil

/** Toplam puan: kategorilerin ağırlıklı ortalaması. Kategoriler eksikse null. */
function scoreReport(kategorien: unknown, part: number): number | null {
  const seen = new Set<string>();
  let sum = 0;
  let weight = 0;
  for (const k of objs(kategorien, 12)) {
    const name = str(k.name, 200).replace(/\s*\(.*$/, '').toLowerCase();
    const key = Object.keys(WEIGHTS[part]).find((w) => name.includes(w));
    const points = typeof k.punkte === 'string' ? parseFloat(k.punkte) : k.punkte;
    if (!key || seen.has(key) || typeof points !== 'number' || !Number.isFinite(points)) continue;
    seen.add(key);
    sum += num(points) * WEIGHTS[part][key];
    weight += WEIGHTS[part][key];
  }
  return weight >= MIN_WEIGHT ? Math.round(sum / weight) : null;
}

/** Modelin raporunu sınırlar içinde okur; puanlanamayan raporda null döner. */
function cleanReport(r: Record<string, unknown>, part: number) {
  const gesamt = scoreReport(r.kategorien, part);
  if (gesamt === null) {
    console.error('Rapor puanlanamadı, eksik kategori', part, objs(r.kategorien, 12).map((k) => str(k.name, 40)).join(' | '));
    return null;
  }
  const ergebnis = gesamt >= 70 ? 'bestanden' : gesamt >= 60 ? 'knapp' : 'nicht bestanden';
  return {
    part,
    gesamt,
    ergebnis,
    fazit: str(r.fazit, 1500),
    kategorien: objs(r.kategorien, 12).map((k) => ({ name: str(k.name, 80), punkte: num(typeof k.punkte === 'string' ? parseFloat(k.punkte) : k.punkte), kommentar: str(k.kommentar, 600) })).filter((k) => k.name),
    fehlend: list(r.fehlend, 30, 300),
    // Eksik noktaların hazır cümleleri (eski raporlarda yok; istemci yokluğunu tolere eder)
    fehlend_so: objs(r.fehlend_so, 15).map((k) => ({ punkt: str(k.punkt, 300), formulierung: str(k.formulierung, 600) })).filter((k) => k.formulierung),
    korrekturen: objs(r.korrekturen, 25).map((k) => ({
      original: str(k.original, 500), korrigiert: str(k.korrigiert, 500), typ: str(k.typ, 40), erklaerung: str(k.erklaerung, 1200), beispiel: str(k.beispiel, 400),
    }))
      // Konuşmada yazım hatası olmaz; model yine de yazarsa atılır
      .filter((k) => k.original && k.korrigiert && (part === 2 || k.typ !== 'Rechtschreibung')),
    besser: objs(r.besser, 10).map((k) => ({ statt: str(k.statt, 400), besser: str(k.besser, 400), warum: str(k.warum, 700) })).filter((k) => k.besser),
    staerken: list(r.staerken, 8, 400),
    vokabeln: objs(r.vokabeln, 14).map((k) => ({ de: str(k.de, 120), tr: str(k.tr, 160) })).filter((k) => k.de),
    abschnitte: objs(r.abschnitte, 4).map((k) => ({ name: str(k.name, 60), verbessert: str(k.verbessert, 4000) })).filter((k) => k.verbessert),
    // En sık hata türüne göre kısa alıştırmalar (eski raporlarda yok; istemci yokluğunu tolere eder)
    uebung: objs(r.uebung, 5).map((k) => ({
      fokus: str(k.fokus, 80), aufgabe: str(k.aufgabe, 600), loesung: str(k.loesung, 600), erklaerung_tr: str(k.erklaerung_tr, 500),
    })).filter((k) => k.aufgabe && k.loesung),
  };
}

function cleanMuster(r: Record<string, unknown> | null, part: number) {
  if (!r) return null;
  const roles = part === 1 ? ['arzt', 'patient'] : ['kandidat', 'oberarzt'];
  const dialog = part === 2 ? [] : objs(r.dialog, 60).map((d) => ({ rolle: str(d.rolle, 20).toLowerCase(), text: str(d.text, 4000) }))
    .filter((d) => d.text && roles.includes(d.rolle));
  const abschnitte = part === 2 ? objs(r.abschnitte, 4).map((d) => ({ name: str(d.name, 60), text: str(d.text, 4000) })).filter((d) => d.name && d.text) : [];
  // Yarım kalmış örnek "baştan sona" sayılmaz
  if (part === 2 ? abschnitte.length < 4 : dialog.length < 8) return null;
  return { hinweis: str(r.hinweis, 1000), dialog, abschnitte };
}

function cleanCase(r: Record<string, unknown>) {
  const c = readCase({ ...r, questions: r.questions });
  if (!c || !c.title) return null;
  return c;
}

/* ------------------------------------------------------------------ değerlendirme hakkı */

const AI_OFF = 'Yapay zekâ erişimin kapalı. Açılması için yöneticiye yaz.';
type Take = { provider?: 'gpt' | 'gemini'; id?: number; error?: string; status?: number };

/** Kişinin iznine göre sağlayıcıyı seçer ve bir hak düşer (karar ve sayım veritabanında, tek işlemde). */
async function takeEval(admin: SupabaseClient, userId: string, skipGpt: boolean): Promise<Take> {
  const { data, error } = await admin.rpc('fsp_eval_take', { p_user: userId, p_skip_gpt: skipGpt });
  if (error) {
    console.error('fsp_eval_take', error);
    return { error: 'Değerlendirme hakkı okunamadı (yapay zekâ izinleri SQL dosyası çalıştırıldı mı?).', status: 500 };
  }
  if (data?.provider) return { provider: data.provider, id: data.id };
  if (data?.reason === 'limit') return { error: `Günlük değerlendirme hakkın (${data.limit}) doldu. Yarın tekrar dene.`, status: 429 };
  if (data?.reason === 'none') return { error: 'FSP değerlendirme iznin kapalı. Açılması için yöneticiye yaz.', status: 403 };
  return { error: AI_OFF, status: 403 };
}

/** Sonuç üretilemediyse düşülen hakkı geri verir. */
async function returnEval(admin: SupabaseClient, id?: number) {
  const { error } = await admin.from('fsp_usage').delete().eq('id', id ?? 0);
  if (error) console.error('Hak geri verilemedi', id, error);
}

/* ------------------------------------------------------------------ sunucu */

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
  return (data?.fsp_daily as number | null | undefined) ?? DAILY_LIMIT;
}

Deno.serve(async (req) => {
  const headers = corsHeaders(req);
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return reply({ error: 'Sadece POST.' }, 405);

  const apiKey = Deno.env.get('GEMINI_API_KEY');
  if (!apiKey) return reply({ error: 'Sunucuda GEMINI_API_KEY tanımlı değil.' }, 500);

  // Sadece gerçek, giriş yapmış kullanıcılar
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData, error: authError } = await admin.auth.getUser(token);
  const user = userData?.user;
  if (authError || !user) return reply({ error: 'Bu özellik için giriş yapman gerekiyor.' }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply({ error: 'Geçersiz istek.' }, 400); }

  // Kişi başı günlük sınır (Gemini kotasını korur)
  const useQuota = async (units: number): Promise<Response | null> => {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data: usage, error } = await admin.from('fsp_usage').select('*').eq('user_id', user.id).gte('at', since);
    if (error) {
      console.error('fsp_usage', error);
      return reply({ error: 'Kullanım bilgisi okunamadı (FSP SQL dosyası çalıştırıldı mı?).' }, 500);
    }
    // Değerlendirmelerin (eval dolu) kendi hakkı var, birim sınırına sayılmaz
    const used = (usage ?? []).reduce((a, r) => a + (r.eval ? 0 : r.units as number), 0);
    const limit = await dailyLimit(admin, user.id);
    if (limit === null) return reply({ error: 'Kullanım bilgisi okunamadı.' }, 500);
    if (limit === 0) return reply({ error: AI_OFF }, 403);
    if (used + units > limit) return reply({ error: 'Günlük FSP yapay zekâ sınırına ulaştın. Yarın tekrar dene.' }, 429);
    await admin.from('fsp_usage').insert({ user_id: user.id, units });
    return null;
  };
  const fail = (r: { error?: string; status?: number }) => reply({ error: r.error }, r.status ?? 502);

  const action = String(body.action ?? '');

  if (action === 'patient' || action === 'oberarzt') {
    const c = readCase(body.case);
    if (!c) return reply({ error: 'Vaka bilgisi eksik.' }, 400);
    const history = readHistory(body.history);
    const level = readLevel(body.level);
    if (action === 'patient' && !history.length) return reply({ reply: c.greeting || 'Guten Tag.' });
    const quota = await useQuota(COST.turn);
    if (quota) return quota;
    // Gemini sohbeti kullanıcı mesajıyla başlamalı
    const turns = history[0]?.role === 'model' ? [{ role: 'user', text: '(Gespräch beginnt)' } as Turn, ...history] : history;
    if (!turns.length) turns.push({ role: 'user', text: '(Der Kandidat ist bereit.)' });
    const r = await callGemini(apiKey, {
      system: action === 'patient' ? patientPrompt(c, level) : oberarztPrompt(c, level),
      turns, maxTokens: 600,
      temperature: action === 'patient' ? (level === 'anfaenger' ? 0.5 : level === 'mittel' ? 0.7 : 0.85) : 0.5, timeoutMs: 45_000, think: 'low',
    });
    if (!r.text) return fail(r);
    const done = /\[ENDE\]/.test(r.text);
    return reply({ reply: r.text.replace(/\[ENDE\]/g, '').trim().slice(0, 2000), done });
  }

  if (action === 'evaluate') {
    const c = readCase(body.case);
    if (!c) return reply({ error: 'Vaka bilgisi eksik.' }, 400);
    const part = [1, 2, 3].includes(Number(body.part)) ? Number(body.part) : 1;
    let material = '';
    if (part === 2) {
      const b = (body.brief && typeof body.brief === 'object' ? body.brief : {}) as Record<string, unknown>;
      const sections = [['Aktuelle Anamnese', b.aktuell], ['Allgemeinanamnese', b.allgemein], ['Röntgenbefund', b.befund], ['Therapieplan', b.therapie]]
        .map(([n, v]) => `### ${n}\n${str(v, 6000) || '(leer)'}`).join('\n\n');
      if (sections.replace(/\(leer\)|###.*\n/g, '').trim().length < 40) return reply({ error: 'Arztbrief çok kısa.' }, 400);
      material = `Arztbrief des Kandidaten:\n\n${sections}`;
    } else {
      const history = readHistory(body.history);
      if (history.filter((t) => t.role === 'user').length < 2) return reply({ error: 'Değerlendirme için konuşma çok kısa.' }, 400);
      material = part === 1
        ? `Gesprächsprotokoll:\n${transcript(history, 'Zahnarzt/Zahnärztin', 'Patient')}`
        : `Gesprächsprotokoll:\n${transcript(history, 'Kandidat', 'Oberarzt')}`;
    }
    const openaiKey = Deno.env.get('OPENAI_API_KEY');
    let take = await takeEval(admin, user.id, !openaiKey);
    if (!take.provider) return fail(take);
    const system = evaluatePrompt(part, c, body.konjunktiv !== false);
    const deadline = Date.now() + EVAL_TOTAL_MS;
    if (take.provider === 'gpt') {
      const best = await callOpenAI(openaiKey!, system, material, 24000, EVAL_OPENAI_MS);
      const report = best && cleanReport(best, part);
      if (report) return reply({ report: { ...report, model: EVAL_MODEL, at: Math.floor(Date.now() / 1000) } });
      // GPT cevap vermedi: hak geri verilir, Gemini izni ve hakkı varsa onunla sürer
      await returnEval(admin, take.id);
      take = await takeEval(admin, user.id, true);
      if (!take.provider) return reply({ error: 'GPT şu an cevap vermedi. Biraz sonra tekrar dene.' }, 502);
    }
    const r = await callGemini(apiKey, {
      system,
      turns: [{ role: 'user', text: material }],
      json: true, maxTokens: 24000, temperature: 0.2, timeoutMs: deadline - Date.now(), think: 'medium',
    });
    const raw = r.text ? parseJson(r.text) : null;
    const report = raw && cleanReport(raw, part);
    if (!report) await returnEval(admin, take.id);
    if (!r.text) return fail(r);
    if (!report) return reply({ error: 'Yapay zekâ geçerli bir değerlendirme döndürmedi. Tekrar dene.' }, 502);
    return reply({ report: { ...report, model: r.model ?? MODEL, at: Math.floor(Date.now() / 1000) } });
  }

  if (action === 'muster') {
    const c = readCase(body.case);
    if (!c) return reply({ error: 'Vaka bilgisi eksik.' }, 400);
    const part = [1, 2, 3].includes(Number(body.part)) ? Number(body.part) : 1;
    const quota = await useQuota(COST.muster);
    if (quota) return quota;
    const r = await callGemini(apiKey, {
      system: musterPrompt(part, c, body.konjunktiv !== false),
      turns: [{ role: 'user', text: 'Schreibe jetzt die Musterlösung.' }],
      json: true, maxTokens: 14000, temperature: 0.4, timeoutMs: 110_000, think: 'low',
    });
    if (!r.text) return fail(r);
    const muster = cleanMuster(parseJson(r.text), part);
    if (!muster) return reply({ error: 'Yapay zekâ geçerli bir örnek döndürmedi. Tekrar dene.' }, 502);
    return reply({ muster });
  }

  if (action === 'case') {
    const fach = str(body.fachgebiet, 60) || 'beliebig';
    const hint = str(body.hint, 6000);
    const quota = await useQuota(COST.case);
    if (quota) return quota;
    const r = await callGemini(apiKey, {
      system: `Du erstellst realistische, aber erfundene Übungsfälle für die Fachsprachprüfung Zahnmedizin in Deutschland.
Alle Namen sind erfunden. Medizinisch korrekt, typisch für die zahnärztliche Praxis, mit relevanten Allgemeinerkrankungen/Medikamenten (z. B. Antikoagulation, Bisphosphonate, Diabetes, Endokarditisrisiko, Allergien), die für die Behandlung wichtig sind.
Antworte NUR mit gültigem JSON in dieser Form:
${CASE_SHAPE}`,
      turns: [{ role: 'user', text: `Fachgebiet: ${fach}${hint ? `\n\nNutze diese Stichpunkte/diesen Erfahrungsbericht als Grundlage (Inhalt umformulieren, Namen erfinden):\n${hint}` : ''}` }],
      json: true, maxTokens: 4000, temperature: 0.9, timeoutMs: 100_000, think: 'low',
    });
    if (!r.text) return fail(r);
    const raw = parseJson(r.text);
    const c = raw && cleanCase(raw);
    if (!c) return reply({ error: 'Yapay zekâ geçerli bir vaka döndürmedi. Tekrar dene.' }, 502);
    return reply({ case: c });
  }

  // Soru bankası: adayın tek bir soruya verdiği cevabı örnek cevapla karşılaştırır
  if (action === 'answer') {
    const question = str(body.question, 500);
    const model = str(body.model, 2000);
    const answer = str(body.answer, 3000);
    if (!question || answer.split(/\s+/).length < 4) return reply({ error: 'Cevap çok kısa.' }, 400);
    const quota = await useQuota(COST.answer);
    if (quota) return quota;
    const patient = body.kind === 'patient';
    const r = await callGemini(apiKey, {
      system: `Du bist Prüfer/in der Fachsprachprüfung Zahnmedizin. Ein ausländischer Zahnarzt beantwortet eine typische Prüfungsfrage auf Deutsch${patient ? ' gegenüber einem Patienten (erwartet: einfache Umgangssprache, keine Fachbegriffe, empathisch)' : ' gegenüber einer Oberärztin (erwartet: kollegiale Fachsprache, strukturiert, vollständige Sätze)'}.
Bewerte Inhalt und Sprache. Erklärungen auf Türkisch, Korrekturen auf Deutsch.
Antworte NUR mit gültigem JSON:
{"punkte": 0-100, "feedback": "2-4 Sätze auf Türkisch: was gut war, was fehlt, sprachliche Hauptfehler", "fehlend": ["fehlende Kernpunkte, kurz, Deutsch"], "korrigiert": "die Antwort des Kandidaten sprachlich korrigiert und leicht ergänzt, Deutsch, höchstens 5 Sätze"}`,
      turns: [{ role: 'user', text: `Frage: ${question}\n\nMusterantwort (Orientierung, nicht wörtlich verlangt): ${model}\n\nAntwort des Kandidaten: ${answer}` }],
      json: true, maxTokens: 1500, temperature: 0.2, timeoutMs: 50_000, think: 'low',
    });
    if (!r.text) return fail(r);
    const raw = parseJson(r.text);
    if (!raw) return reply({ error: 'Yapay zekâ geçerli bir değerlendirme döndürmedi. Tekrar dene.' }, 502);
    return reply({ check: { punkte: num(raw.punkte), feedback: str(raw.feedback, 1200), fehlend: list(raw.fehlend, 8, 200), korrigiert: str(raw.korrigiert, 1500) } });
  }

  // Kurs okuyucusu: bir paragrafın Türkçe çevirisi (istemci önbelleğe alır)
  if (action === 'translate') {
    const text = str(body.text, 4000);
    if (!text) return reply({ error: 'Metin boş.' }, 400);
    const quota = await useQuota(COST.translate);
    if (quota) return quota;
    const r = await callGemini(apiKey, {
      system: `Du übersetzt Lernmaterial für die Fachsprachprüfung Zahnmedizin aus dem Deutschen ins Türkische für eine türkische Zahnärztin.
Übersetze genau und natürlich. Wichtige deutsche Fachbegriffe bleiben beim ersten Vorkommen in Klammern stehen, z. B. "kanal tedavisi (Wurzelkanalbehandlung)".
Fragen an Patienten und Redemittel übersetzt du sinngemäß. Gib NUR die Übersetzung aus, ohne Einleitung, ohne Markdown.`,
      turns: [{ role: 'user', text }],
      maxTokens: 2500, temperature: 0.2, timeoutMs: 40_000, think: 'low',
    });
    if (!r.text) return fail(r);
    return reply({ tr: r.text.slice(0, 8000) });
  }

  return reply({ error: 'Bilinmeyen işlem.' }, 400);
});
