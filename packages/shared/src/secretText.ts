import { JWT, TOKEN_PREFIX } from "./telemetryScrub.ts";

const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;
// `git@host` and `https://name@host` name an account and hold no password.
const URL_WITH_PASSWORD = /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/@:]{1,200}:[^\s/@]{1,200}@/i;
const AUTHORIZATION =
  /\b(?:bearer|authorization["'`]?[ \t]{0,4}[:=][ \t]{0,4}["'`]?\w{1,20})[ \t]{1,4}([^\s"'`]{8,})/gi;
const NAME =
  /(?<![A-Za-z])(?:senhas?|passwords?|passwd|pwd|passphrase|secret[ _-]?key|token|secret|segredo|api[ _-]?key|chave[ _-](?:d[ea][ _-](?:api|acesso)|secreta|privada)|access[ _-]?key|private[ _-]?key|client[ _-]?secret)(?![A-Za-z])/gi;
/** `dbPassword`, `DB_PASSWORD_PROD` */
const IDENTIFIER =
  /(?<=[a-z])(?:Password|Passwd|Token|Secret|ApiKey|AccessKey|PrivateKey|SecretKey)(?![a-z])|(?:PASSWORD|TOKEN|SECRET|(?:API|ACCESS|PRIVATE|SECRET)_KEY)(?:_[A-Z0-9]{1,20}){1,3}(?![A-Za-z])/g;
const PASSWORD_NAME = /^(?:senhas?|passwords?|passwd|pwd|passphrase)(?:_[A-Z0-9_]+)?$/i;
const LONGEST_MATCH = 600;

// What follows a name, up to the value and the rest of its line.
const WORD = String.raw`[ \t]{1,4}[^\s:=|]{1,30}`;
const MARKS = "[ \\t\"'`*_]{0,8}";
const VALUE = "([^\\s\"'`|]{6,})([^\\n]{0,200})";
/** `senha: x`, `senha do banco: x`, `API_KEY=x` */
const LABELLED = new RegExp(
  `^([ \\t]{1,4}(?:d[aeo]s?|para|n[ao]|for|of|to)(?:${WORD}){1,3})?${MARKS}([:=])${MARKS}${VALUE}`,
  "i",
);
/** `a senha atual do banco é x`, `| senha | x |` */
const IN_SENTENCE = new RegExp(
  `^(?:${WORD}){0,5}?${MARKS}(?:[:=|]|[ \\t](?:é|eh|são|era|is|are|was)(?=[ \\t:]))[ \\t:]{0,4}(?:(?:a|o|the|now|agora)[ \\t]{1,4})?${MARKS}${VALUE}`,
  "i",
);
const NEXT_LINE = new RegExp(
  `^(?:${WORD}){0,5}?${MARKS}:?${MARKS}\\r?\\n[\\s>"'\`*_-]{0,20}${VALUE}`,
  "i",
);
/** `use a senha x` */
const UNMARKED = new RegExp(`^[ \\t]{1,4}${MARKS}${VALUE}`);

// Where to find a secret, or that one goes here, instead of the secret itself.
const REFERENCE =
  /^(?:https?:\/\/|\$|<|\{|\[|\*{3}|•|process\.|import\.meta|env\b|[A-Z][A-Z0-9_]+$|(?:[\w.@-]+\/)+[\w.@-]+\.\w+(?::\d+)?$)/;
const COMMON_WORD =
  /^(?:1password|(?:sha|md|base|oauth|utf|ed)-?\d{1,5}(?:-[a-z]+)?|[\w-]+\.(?:[cm]?[jt]sx?|json|mdx?|ya?ml|toml|env|py|sh|sql|txt)(?::\d+)?)$/i;

const trimmed = (value: string) => value.replace(/[.,;:)\]*_]+$/, "");
const isReference = (text: string) => REFERENCE.test(text) || COMMON_WORD.test(text);
const mixesDigits = (text: string) => /\d/.test(text) && /\p{L}/u.test(text);
const isAlone = (rest: string) => /^["'`*_.,;)|\s]*$/.test(rest);
const looksLikeKey = (text: string) =>
  (text.match(/[A-Za-z0-9]{8,}/g) ?? []).some((run) => mixesDigits(run));

/** Whether a value is unlike any word, so that the text around it need not say that it is one. */
const standsOut = (value: string, isPassword: boolean) => {
  const text = trimmed(value);
  if (text.length < 6 || isReference(text)) return false;
  return isPassword ? mixesDigits(text) || /^\d+$/.test(text) : looksLikeKey(text);
};

function labelledHoldsValue(after: string, isPassword: boolean): boolean {
  const [, purpose, separator, value = "", rest = ""] = LABELLED.exec(after) ?? [];
  const text = trimmed(value);
  if (text.length < 6 || isReference(text)) return false;
  // A sentence about passwords goes on after its first word; a password stands alone.
  if (isPassword) return /\d|[a-z][A-Z]/.test(text) || isAlone(rest);
  if (purpose !== undefined) return looksLikeKey(text);
  return mixesDigits(text) || (separator === "=" && text.length >= 16);
}

function namesSecret(text: string): boolean {
  for (const match of [...text.matchAll(NAME), ...text.matchAll(IDENTIFIER)]) {
    const isPassword = PASSWORD_NAME.test(match[0]);
    const start = match.index + match[0].length;
    const after = text.slice(start, start + LONGEST_MATCH);
    if (labelledHoldsValue(after, isPassword)) return true;
    const inSentence = IN_SENTENCE.exec(after)?.[1];
    if (inSentence !== undefined && standsOut(inSentence, isPassword)) return true;
    const [, below, rest = ""] = NEXT_LINE.exec(after) ?? [];
    if (below !== undefined && isAlone(rest) && standsOut(below, isPassword)) return true;
    const [, unmarked, tail = ""] = UNMARKED.exec(after) ?? [];
    if (
      unmarked !== undefined &&
      standsOut(unmarked, isPassword) &&
      (!isPassword ||
        isAlone(tail) ||
        /[a-z].*[A-Z]|[A-Z].*[a-z]|[@#$%&!^+?]/.test(trimmed(unmarked)))
    ) {
      return true;
    }
  }
  return false;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.replaceAll(/[`*_"']/g, "").trim());

/** A table with a password or key column, whose name is only in the heading. */
function tableHoldsSecret(text: string): boolean {
  let columns: ReadonlyArray<{ readonly index: number; readonly isPassword: boolean }> = [];
  let previous = "";
  for (const line of text.split("\n")) {
    if (!line.includes("|")) {
      columns = [];
    } else if (/^[\s|:-]*-[\s|:-]*$/.test(line)) {
      columns = cells(previous).flatMap((cell, index) => {
        const name = cell.match(NAME)?.[0];
        return name === undefined ? [] : [{ index, isPassword: PASSWORD_NAME.test(name) }];
      });
    } else if (columns.length > 0) {
      const row = cells(line);
      if (
        columns.some(({ index, isPassword }) => {
          const cell = row[index] ?? "";
          return !/\s/.test(cell) && standsOut(cell, isPassword);
        })
      ) {
        return true;
      }
    }
    previous = line;
  }
  return false;
}

/**
 * Whether a text looks like it holds a password, key or token. A guess: it misses secrets that look
 * like ordinary words. It leaves alone random runs without a name, such as commit hashes and UUIDs.
 */
export function looksLikeSecret(source: string): boolean {
  const text = source.normalize("NFC");
  return (
    PRIVATE_KEY.test(text) ||
    URL_WITH_PASSWORD.test(text) ||
    text.search(JWT) !== -1 ||
    // Real tokens hold a digit; names such as `npm_config_registry` only share their first letters.
    [...text.matchAll(TOKEN_PREFIX)].some(([token]) => /\d/.test(token)) ||
    [...text.matchAll(AUTHORIZATION)].some(([, value = ""]) => standsOut(value, false)) ||
    namesSecret(text) ||
    tableHoldsSecret(text)
  );
}
