// FSP röntgen görüntüleri: vaka kimliği → görüntü eşlemesi (content/fsp-xray.json) için saf yardımcılar.

const XRAY_START = /^(Zahnfilm|Einzelzahnfilm|OPG|Röntgen|Bissflügel|DVT|Aufbissaufnahme|Mitgebrachtes OPG)/;
const KLIN_START = /^(Klinisch|Intraorales Bild|Palpation)/;

/** Yazılı bulguyu röntgen ve klinik kısma ayırır. Başlığı olmayan cümle önceki kısma aittir. */
export function splitBefund(text) {
  const out = { roentgen: [], klinisch: [] };
  let cur = 'roentgen';
  for (const s of String(text || '').trim().split(/(?<=\.)\s+(?=[A-ZÄÖÜ])/)) {
    if (KLIN_START.test(s)) cur = 'klinisch';
    else if (XRAY_START.test(s)) cur = 'roentgen';
    if (s) out[cur].push(s);
  }
  return { roentgen: out.roentgen.join(' '), klinisch: out.klinisch.join(' ') };
}

/** Vakanın görüntüsü (hinweis: görüntünün vakadan küçük farkları) ya da null. */
export function xrayFor(data, caseId) {
  const m = data?.cases?.[caseId];
  const im = m && data.images?.[m.img];
  return im ? { ...im, hinweis: m.hinweis || '' } : null;
}

/** Yapay zekâya giden vaka: aday gerçek bir görüntü gördüyse onda ne göründüğü de eklenir. */
export function aiCase(data, caseId, c) {
  const im = xrayFor(data, caseId);
  return im ? { ...c, bild: `${im.art}: ${im.zeigt}${im.hinweis ? ` Abweichung vom Fall: ${im.hinweis}` : ''}` } : c;
}
