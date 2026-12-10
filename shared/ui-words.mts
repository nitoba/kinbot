// (#204) The words a bot's card may not use: the ones that make it look like Kinbot asking, and the ones that ask a person for
// a secret. A list of words never closes, so this is the first of two fences: Kinbot also writes its own line ("Don't type
// passwords here") under every card a person can type in, whatever the bot wrote. The words are compared folded (accents,
// invisible characters, look-alike letters and spaced-out letters gone), so a Cyrillic "senha" reads as the Latin one.

/** Characters nobody sees. The zero-width joiner stays where it joins an emoji; everywhere else it only hides something. */
const INVISIBLE =
  // oxlint-disable-next-line no-misleading-character-class -- single code points, each listed on its own
  /[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]|(?<![\p{Extended_Pictographic}\ufe0f\u{1f3fb}-\u{1f3ff}])\u200d/gu;
export const stripInvisible = (value: string): string => value.replace(INVISIBLE, "");

/** Letters of other alphabets (and a few of Latin's own) that read as a Latin one. */
const LOOKALIKE: Record<string, string> = Object.fromEntries(
  (
    [
      ["a", "аαɑ"],
      ["b", "ьвʙꮟᏼ"],
      ["c", "сϲ"],
      ["d", "ԁ"],
      ["e", "еєεҽ"],
      ["g", "ɡ"],
      ["h", "һн"],
      ["i", "іıιӏɪꭵ"],
      ["j", "ј"],
      ["k", "кκᴋĸƙꮶ"],
      ["l", "ł"],
      ["m", "м"],
      ["n", "пηոɴ"],
      ["o", "оοօᴏø"],
      ["p", "рρ"],
      ["q", "ԛ"],
      ["s", "ѕ"],
      ["t", "тτᴛꭲ"],
      ["u", "υս"],
      ["v", "ѵν"],
      ["w", "ԝω"],
      ["x", "хχ"],
      ["y", "уγ"],
      ["z", "ᴢ"],
    ] as const
  ).flatMap(([latin, others]) => [...others].map((other) => [other, latin])),
);

/** A text as it is compared, never as it is shown. */
export function foldText(value: string): string {
  const plain = [
    ...stripInvisible(value.normalize("NFKD"))
      .replace(/\u200d/g, "")
      .replace(/\p{M}/gu, "")
      .toLowerCase(),
  ]
    .map((char) => (Object.hasOwn(LOOKALIKE, char) ? LOOKALIKE[char]! : char))
    .join("");
  // "s e n h a", "k-i-n-b-o-t": letters set apart are the word they spell.
  return plain
    .replace(/(?<![\p{L}\p{N}])\p{L}(?:[\s.\-_*·|]+\p{L}){2,}(?![\p{L}\p{N}])/gu, (run) =>
      run.replace(/[^\p{L}]/gu, ""),
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** 1 for l, 3 for e, @ for a: only tried on a whole text, beside the plain reading. */
const unleet = (folded: string): string =>
  folded.replace(
    /(?<=\p{L})[0134578@$]|[0134578@$](?=\p{L})/gu,
    (char) => "oieastba"["013457@$".indexOf(char)] ?? char,
  );
const readings = (value: string): string[] => {
  const folded = foldText(value);
  return [folded, unleet(folded)];
};
const says = (value: string, ...patterns: RegExp[]) =>
  readings(value).some((reading) => patterns.some((pattern) => pattern.test(reading)));

/** The product's name, where a card says who it is from (a title, a badge, a button): only Kinbot signs its own cards. */
export const namesKinbot = (value: string): boolean => says(value, /(?<!\p{L})kin[\s.\-_·|]?bots?(?!\p{L})/u);

/** The locks, keys and shields a person reads as "the app is asking". */
export const SEAL_EMOJI = /[\u{1f50f}-\u{1f513}\u{1f5dd}\u{1f6e1}\u{26bf}]/u;

/** Kinbot's own request, in words, wherever it is written. */
export const claimsSeal = (value: string): boolean =>
  says(
    value,
    /(?:request|approval|official|pedido|solicitac\p{L}*|aprovac\p{L}*|oficial|desenhad[oa]|drawn)[^.!?\n]{0,14}(?<!\p{L})kin[\s-]?bot(?!\p{L})/u,
    /(?<!\p{L})kin[\s-]?bot(?!\p{L})[^.!?\n]{0,14}(?:request|approv|official|needs you|requires|asks|is asking|security|pedido|pede|pergunta|precisa d|exige|oficial|seguranca)/u,
  );

const SECRET_NOUN = [
  "pass(?:word|code|phrase)s?",
  "senhas?",
  "palavra[\\s-]passe",
  "contrasenas?",
  "mot de passe",
  "passwort",
  "kennwort",
  "secrets?",
  "segredos?",
  "(?:api|access|private|secret|security|recovery|ssh)[\\s_-]*keys?",
  "chaves? (?:privada|de acesso|de seguranca|secreta|da api|de api)",
  "(?:api|access|auth|bearer|refresh)[\\s_-]*tokens?",
  "tokens?",
  "cvv2?",
  "cvc2?",
  "otp",
  "2fa",
  "mfa",
  "totp",
  "pins?",
  "(?:seed|recovery|backup) (?:phrase|words?)",
  "frase (?:de recuperacao|secreta|semente)",
  "(?:verification|security|access|login|sign[\\s-]?in|sms|confirmation|auth\\w*|recovery|backup|one[\\s-]?time|activation)[\\s_-]*codes?",
  "codes? (?:from (?:the |your )?(?:sms|text|e-?mail|app|phone)|(?:you|we|i) (?:received|sent|got|just sent)|by (?:sms|text)|sent to)",
  "codigos? (?:(?:do|de|por|via|no|pelo|que|seu)\\s+)?(?:sms|whatsapp|celular|verificac\\w*|seguranca|acesso|confirmacao(?! d[ao]s? (?:reserva|pedido|voo|compra))|autenticac\\w*|login|recuperac\\w*|ativacao|chegou|recebeu|recebi\\w*|te mandei|te enviei|mandamos|enviamos)",
  "(?:credit|debit) cards?",
  "card (?:number|details)",
  "cart(?:ao|oes) de (?:credito|debito)",
  "numero d[oe] (?:seu )?cartao",
  "credentials?",
  "credencia(?:l|is)",
].join("|");
const SECRET = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SECRET_NOUN})(?![\\p{L}\\p{N}])`, "u");
/** A label that is only this asks for a code or a sign-in, whatever else the card says. */
const BARE =
  /^(?:(?:o|a|the|your|seu|sua|enter|digite|informe)\s+)*(?:code|codigo|login|clave|user(?:name)? and password)[\s:.*?!]*$/;
const ASK =
  "digit[ae]|informe|insira|escrev[ae]|col(?:e|oque)|envi[ea]|mand[ae]|preencha|confirme|passe|ingres[ae]|enter|type|paste|provide|send|write|give|confirm|submit|fill in|share";
const ASKS = new RegExp(
  `(?<!\\p{L})(?<!(?:nao|nunca|jamais|never|don'?t|don\u2019t|not)\\s)(?:${ASK})\\s(?:[^.!?\\n]{0,40}\\s)?(?:${SECRET_NOUN})(?![\\p{L}\\p{N}])`,
  "u",
);
const YOURS = new RegExp(`^(?:your|sua|seu|tu)\\s+(?:${SECRET_NOUN})[\\s:.*?!]*$`, "u");

/** A field's own words (its name, label, placeholder): naming a secret at all is asking for it. */
export const asksSecretField = (value: string): boolean => {
  const split = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return [value, split].some((form) => says(form, SECRET, BARE));
};

/** Any other words of a card a person can type in: refused when they ask for a secret ("type your password below"), not when they mention one. */
export const asksSecretAround = (value: string): boolean => says(value, ASKS, YOURS);
