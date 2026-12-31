/** Keep compound names, including Persian half spaces. */
export function patientName(raw: string) {
  return raw.normalize("NFKC").replace(/[يىئ]/gu, "ی").replace(/ك/gu,"ک")
    .replace(/ـ|[^\p{L} \u200c]/gu,"").replace(/^[ \u200c]+/u,"").replace(/ +/g," ");
}
