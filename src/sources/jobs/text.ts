/** Text helpers for job adverts: HTML to plain text, personal-data scrubbing and short snippets. */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", euro: "€", bull: "•" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** Plain text from advert HTML. Greenhouse double-encodes its content, so entities are decoded before tags are removed. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  let text = /&lt;\/?[a-z]/i.test(html) ? decodeEntities(html) : html;
  text = text
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|ul|ol|tr|section)>|<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const EMAIL = /[A-Z0-9._%+-]+(?:@|\s?\[at\]\s?)[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** Irish and international phone shapes: +353 1 234 5678, (01) 234 5678, 087 123 4567, 1800 123 456. */
const PHONE = /(?<![\w/.-])(?:\+|00)\d{1,3}[\s().-]*(?:\d[\s().-]*){6,12}\d(?!\w)|(?<![\w/.-])\(?0\d{1,3}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?![\w-])/g;
const NAME = "[A-Z][a-zA-Z'’-]+(?:\\s+(?:[A-Z][a-zA-Z'’-]+|[A-Z]\\.)){0,2}";
/** Case-insensitive source for a literal phrase, without the regex "i" flag (the name part must stay case-sensitive). */
const anyCase = (source: string) => source.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const LEAD = anyCase("contact|call|phone|ring|email|e-mail|speak (?:to|with)|reach out to|get in touch with|queries to|enquiries to|(?:send|forward|submit)(?: (?:your|a|an|the))?(?: (?:cv|c\\.v\\.|resume|application|details))? to|(?:cv|applications?) to|consultant|recruiter|hiring manager");
/** "contact Mary Byrne", "Call John on", "speak to Aoife O'Neill", "send your CV to Tom": the name is removed, the instruction kept. */
const CONTACT_NAME = new RegExp(`\\b((?:${LEAD})(?:\\s*[:\\-–])?\\s+)(?:(?:Mr|Mrs|Ms|Miss|Dr)\\.?\\s+)?${NAME}`, "g");
const NAME_STOP = /^(?:us|our|the|a|an|hr|human|recruitment|talent|careers?|jobs?|info|accounts?|finance|team|reception|head|office|me|him|her|them|your|you|this|that|today|now|for|to|on|at|in|via|with|sage|xero|sap|oracle|microsoft|excel)$/i;

/**
 * Removes personal contact details from advert text: email addresses, phone numbers, LinkedIn profile
 * links and the names of recruiters or contacts. Company names and addresses are left alone.
 */
export function scrubPii(text: string): string {
  return text
    .replace(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/\S+/gi, "[link removed]")
    .replace(EMAIL, "[email removed]")
    .replace(PHONE, "[phone removed]")
    .replace(CONTACT_NAME, (match, lead: string) => {
      const name = match.slice(lead.length).replace(/^(?:Mr|Mrs|Ms|Miss|Dr)\.?\s+/, "");
      const first = name.split(/\s+/)[0] ?? "";
      return NAME_STOP.test(first) ? match : `${lead}[name removed]`;
    });
}

/** A short, single-line, scrubbed excerpt cut at a word boundary. */
export function snippet(text: string, max = 240): string {
  const flat = scrubPii(text).replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > max * 0.6 ? space : max).trimEnd()}…`;
}

/** Lower-case, accent-free, punctuation-free form used for matching. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}
