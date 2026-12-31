import { linuxHome, sensitive } from "./questions.ts";

// The words of OMP that may leave this computer, and what a reply comes to.

const length = (s: string) => [...s].length;
export function clip(s: string, max: number) {
  const all = [...s];
  if (all.length <= max) return s;
  const cut = all.slice(0, max - 1).join("");
  // A whole sentence reads better than a longer fragment.
  const stop = Math.max(...["。", "！", "？", "；", "! ", "? ", ". "].map((c) => cut.lastIndexOf(c)));
  if (length(cut.slice(0, stop + 1)) >= max * 0.35) return cut.slice(0, stop + 1).trim();
  return cut.replace(/([^\x20-\x7e]|[\x21-\x7e]\s)[\x21-\x7e]{1,14}$/, "$1").trim() + "…";
}

export const control = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const invisible = /[\u00ad\u034f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const keyed =
  /-----BEGIN |\b(?:sk|pk|rk)[-_][\w-]{12,}|\bgh[pousr]_\w{16,}|\bgithub_pat_\w{16,}|\bx(?:ox[abeprs]|app)-[\w-]{10,}|\bA(?:KI|SI)A[0-9A-Z]{12,}|\bAIza[\w-]{20,}|\beyJ[\w-]{8,}\.[\w-]{8,}|\bbearer\s+[\w.~+/-]{8,}/i;
// NAME=value and name: value, where the name alone says it is a credential.
const named =
  /(?:key|token|secret|passw(?:or)?d|pwd|auth|credential)(?:[\w-]{0,40}["']?\s*(?:=\s*\S|[:：]\s*["']?(?=[\x21-\x7e]*\d)(?=[\x21-\x7e]*[a-z])[\x21-\x7e]{6,})|["']?\s*[:：]\s*["']?\d{4})/i;
// A label next to a value. `sensitive` also decides which questions the phone may answer, so it stays as it is.
const labelled =
  /(?:校验|动态|访问|提取|解压|恢复|激活|安全|兑换|登录)码|卡号|身份证|护照|\bpwd\b|pass(?:code|wd|phrase)|pass\s*[=:]|\bcookie\b|authorization|(?:verification|security|access|login|recovery|backup) code|your code\s*(?:is\b|[:：=]|\d{4})/i;
const always = /[密驗][碼證]|助记词|助記詞|seed phrase|mnemonic/i;
const value = /\d{3,}|[a-z]\d|\d[a-z]/i;
// Words that only sound like one, and a count of tokens.
const harmless =
  /\bauthor(?:s|ed|ity)?\b|\bsecretar(?:y|ies|iat|ial)\b|\b(?:key(?:word|note|board)|turkey)s?\b|\b(?:\w{1,12}_)?tokens(?:\s*[=:：]\s*\d[\d,.]{0,9}[kmb]?)?(?![\w=:：])|\btoken_(?:count|limit|budget|usage)\s*[=:：]\s*\d{1,9}\b/gi;
function secret(text: string) {
  const s = text.replace(harmless, "");
  return (
    named.test(s) ||
    sensitive.test(s) ||
    always.test(s) ||
    ((labelled.test(s) || /\bPIN\b/.test(s)) && value.test(s))
  );
}
// /Users/<name> on its own is a person, not a file.
const tail = (path: string) =>
  (/^\/(?:Users|home)\/[^/]+\/?$/i.test(path) ? "" : path)
    .split(/[\\/]+/)
    .filter((p) => p && p !== "~" && !/^\.+$/.test(p))
    .at(-1) ?? "…";

// Whatever is not Chinese passes only as a word, a number, a date, a version, a short
// name or a file. A list of what may pass has an end. A list of secrets has none.
const file =
  /\.(?:[cm]?[jt]sx?|json[lc]?|py|ipynb|md|csv|tsv|xls[xmb]?|doc[xm]?|ppt[xm]?|pdf|rtf|tex|txt|key|pages|numbers|epub|eml|msg|ics|parquet|feather|pkl|db|sqlite|html?|s?css|vue|sh|bat|ps1|sql|ya?ml|toml|ini|conf|xml|plist|lock|env|log|srt|diff|patch|zip|rar|7z|tar|gz|dmg|pkg|png|jpe?g|heic|gif|tiff?|svg|webp|mp[34]|m4a|mov|mkv|webm|wav|swift|go|rs|java|kt|rb|php|c(?:c|pp)?|h(?:pp)?)(?::\d{1,5}){0,2}$/i;
// An amount with its unit, or a quarter: 2.4x, -3.4pp, US$12.3, 800G, 4Q24, 2026E.
const figure =
  /^[-+]?(?:(?:us|hk)?\$?\d{1,5}(?:\.\d{1,6})?(?:%|pp|bps?|x|[kmbtgwhdsye]|[kmgt](?:b|bps|w|wh|hz)|bn|mn|[cmnk]m|kg|ms)?|[1-4]?[qh][1-4]?(?:\d\d){0,2}e?|fy\d\d(?:\d\d)?e?)$/i;
const figures = (s: string) => s.split(/[/~]|(?<=[\w%])-/).every((p) => figure.test(p));
const company = /(?:^|[^A-Za-z\d.])(?:[A-Z]{1,5}|\d{4,6})\.[A-Z]{1,2}$/;
const ordinary = (p: string) =>
  /^\d+$/.test(p)
    ? p.length <= 8
    : /\d/.test(p)
      ? p.length <= 7
      : p.length <= 9 ||
        // Capitals only where a new word starts. Random letters do not look like that.
        (p.length <= 24 && /^[A-Z]?[a-z]*(?:[A-Z]{1,6}[a-z]{2,}|[A-Z]{2,12})*(?:[A-Z][a-z]?)?$/.test(p));
function known(run: string): boolean {
  if (!/[a-z\d]/i.test(run)) return true;
  if (/[@\\;!?]|(?:\d{1,3}\.){3}\d/.test(run)) return false;
  const equals = run.indexOf("=");
  if (equals >= 0) {
    const name = run.slice(0, equals),
      amount = run.slice(equals + 1);
    return (
      (!amount || figures(amount)) && (!name || ((/^[a-z]/i.test(name) || figures(name)) && known(name)))
    );
  }
  // A dotted name is a file, a listed company or a short form. Never a site.
  const dotted = run.split(/[/~+&*-]/).filter((p) => /[a-z]\.[a-z]/i.test(p));
  if (
    dotted.length &&
    !file.test(run) &&
    !dotted.every((p) => company.test(p)) &&
    !/^(?:(?:[a-z]\.)+[a-z]?|[A-Z]{1,5}\.[A-Z]{1,2})$/i.test(run)
  )
    return false;
  const parts = run
    .split(/[/~+-]/)
    .filter((p) => !figure.test(p))
    .flatMap((p) => p.split(/[^a-z\d]+/i))
    .filter(Boolean);
  return parts.every(ordinary) && parts.filter((p) => /\d/.test(p) && /[a-z]/i.test(p)).length < 3;
}
// OMP names its tools in words, "mcp__files__read_shared". Anything else could be a key.
export function toolName(name: string) {
  const parts = name.split(/[^a-z\d]+/i);
  return /^[\w.:-]{1,48}$/.test(name) &&
    !keyed.test(name) &&
    parts.every((p) => p.length <= 9 || ordinary(p)) &&
    parts.filter((p) => /\d/.test(p) && /[a-z]/i.test(p)).length < 3
    ? name
    : "";
}
// Of a path only the file or the last folder is left. "元/kW/年" and "45.0/52.5" are no paths.
const root =
  /^(?:_|Users|home|Volumes|private|opt|tmp|var|mnt|srv|data|etc|usr|root|Applications|Library|System|Network)$/i;
const isFile = (name: string) =>
  !company.test(name) && (file.test(name) || /[a-z_\p{Script=Han}].*\.[a-z][a-z\d]{0,5}$/iu.test(name));
function absolute(path: string, at: number, line: string) {
  const first = /^(?:~|\.{1,2})?\/([^/]*)/.exec(path)![1];
  if (/^[~.]/.test(path) || root.test(first) || isFile(path.split("/").at(-1)!)) return tail(path);
  if (!/^[a-z_.][a-z\d_.-]{2,}$/.test(first)) return path;
  return (/^$|[\s([{<"'“‘（【《：:，,]/.test(line[at - 1] ?? "") ? "" : "…") + tail(path);
}
const plain = (s: string) =>
  s
    .replace(/[^\s"'()<>{}[\],\u0080-\uffff]+/g, (t) => {
      const end = /[;!?.:]*$/.exec(t)!.index;
      return (known(t.slice(0, end)) ? t.slice(0, end) : "…") + t.slice(end);
    })
    // Phone, card and identity numbers in groups. Dates and lists of years are not.
    .replace(/\+?\(?\d[\d ()-]{8,}\d/g, (t) =>
      t.replace(/\b(?:19|20)\d\d(?:-\d\d?){0,2}\b|\D/g, "").length >= 9 ? "…" : t,
    );

// The one filter for a short line. Fail closed: a sentence that still looks
// like a secret is dropped whole and the caller shows its fixed wording.
export function outward(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  // Never cut a long text inside a word: half a key no longer looks like one.
  let s = raw.length > 1200 ? raw.slice(0, 1200).replace(/[\x21-\x7e]+$/, "") : raw;
  s = s
    .replace(invisible, "")
    .replace(control, " ")
    .replace(/[\u2010-\u2012\u2212]/g, "-")
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    // Full-width letters, digits, dots and signs read like the plain ones.
    .replace(/[\uff0d-\uff19\uff20-\uff3a\uff3f\uff41-\uff5a]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    // 【…】 is how a bank signs a text message.
    .replace(/【([^】]*)】/g, "$1 ");
  if (keyed.test(s)) return "";
  s = s
    .replace(/(`+)([\s\S]*?)\1/g, (_, q, code) =>
      /\s/.test(code.trim()) || code.length > 60 ? "…" : code.trim(),
    )
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(
      // Markup, not "n<k" and not a placeholder such as <name>.
      /<!--.*?(?:-->|$)|<\/?(?:[abipqsu]|abbr|audio|blockquote|br|center|code|d[dlt]|del|details|div|em|font|form|h[1-6]|hr|iframe|img|input|ins|kbd|label|li|mark|ol|picture|pre|samp|script|small|source|span|strike|strong|style|su[bp]|summary|svg|table|t[bfh]?(?:ody|oot|ead)|t[dhr]|ul|video)(\s[^<>]{0,300})?\/?>/g,
      (tag, more = "") =>
        /^[\s/]*$|^\s+(?:[a-z:-]{1,20}=|(?:open|hidden|checked|disabled|controls)\b)/i.test(more) ? "" : tag,
    )
    .replace(/\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s<>"'，。；、）)】」』]*/gi, "…")
    .replace(/\S*[?&][\w.-]+=\S*/g, "…")
    .replace(/\b([A-Z][A-Z\d_]{2,})=([\x21-\x7e]+)/g, (t, name, value) =>
      known(name) && figures(value.replace(/[;!?.:,)\]}]+$/, "")) ? t : name + " … ",
    )
    .replace(/\b[a-z]:\\[^\s"'，。；、）)]+/gi, tail)
    // A folder name may contain spaces. Everything up to the last slash goes.
    .replace(
      /(?<![\w.~/-])(?:~|\/(?:Users|home|Volumes|private|opt|tmp|var|mnt|srv|data))\/(?:(?!\.\w{1,6}[\s\p{Script=Han}]|\s(?:~|\.{1,2})?\/)[^\n"'“”，。；：:、（）()])*\/(?=[^\s/"'“”，。；：:、（）()])/giu,
      "/_/",
    )
    .replace(
      /(?<![\w.~/%-])(?:~|\.{1,2})?\/[a-z_.][^\s/"'“”，。；：:、（）()]*(?:\/[^\s/"'“”，。；：:、（）()]+)+\/?/gi,
      absolute,
    )
    .replace(/(?<![\w/-])~\/[^\s"'“”，。；：:、（）()]+/g, tail)
    .replace(/(?<![\w./-])[\w.-]+(?:\/[\w\p{Script=Han}.-]+)*\/[\w\p{Script=Han}.-]+\.\w{1,6}\b/gu, (p) =>
      isFile(p.split("/").at(-1)!) ? tail(p) : p,
    )
    .replace(
      /(\p{Script=Han})\/(?:[^\s/，。；：、]+\/)*([^\s/，。；：、]+\.[a-z]\w{0,5}\b)/giu,
      (t, before, name) => (isFile(name) ? before + "…" + name : t),
    )
    // "PE > 15x" compares. "make > out/log.txt" is a command.
    .replace(
      /(?<![\w./-])[a-z][\w./-]*(?:\s+[\x21-\x7e]+)*?\s+--?[a-z][\x20-\x7e]*|[\x21-\x7e]+\s+(?:&&|\|\||\|(?=\s*(?:xargs|[ef]?grep|rg|sed|awk|head|tail|sort|uniq|wc|cut|tr|tee|jq|less|more|cat|(?:ba|z)?sh|python3?|node|bun|perl|ruby|ssh|sudo|pbcopy|column)\b)|>>?(?=\s+(?:[~.]{0,2}\/|[a-z_][\w-]*[./]\w*[a-z])))\s+[\x20-\x7e]+|\$\([^)]*\)/gi,
      "…",
    )
    // A line copied from a terminal.
    .replace(/(?:(?<!\w)\$|(?<![\w)]\s{0,3})%)\s+[a-z./~][\x20-\x7e]*/gi, "…")
    .replace(/(?<!\d)\*\*|\*\*(?!\d)|__|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^\s*_][^*_]*)[*_](?![\w*])/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, "$1");
  if (secret(s) || linuxHome.test(s)) return "";
  s = plain(s)
    .replace(/\s+/g, " ")
    .replace(/…(?:\s*…)+/g, "…")
    .trim();
  return /[\p{L}\p{N}]/u.test(s) ? clip(s, max) : "";
}

// A reply can be written to be slow. One pass over it, 30 lines at most, and no
// pattern ever sees more than this much of a line.
const width = 400;
// Never cut inside a word: half a key no longer looks like one.
const startOf = (line: string) =>
  line.length > width ? line.slice(0, width).replace(/[\x21-\x7e]+$/, "") : line;
const endOf = (line: string) =>
  line.length > width ? line.slice(-width).replace(/^[\x21-\x7e]+/, "") : line;

// The first and the last lines of prose. Code, tables, rules and comments are not prose,
// and what a line is shows at its start.
type Prose = { first: string[]; last: string[]; count: number };
function prose(markdown: string): Prose {
  const first: string[] = [],
    last: [number, number][] = [];
  let count = 0,
    fence = "",
    comment = false;
  for (let from = 0, to; from < markdown.length; from = to + 1) {
    to = markdown.indexOf("\n", from);
    if (to < 0) to = markdown.length;
    const start = markdown.slice(from, Math.min(to, from + 80)).trim();
    if (comment) comment = !markdown.slice(from, to).includes("-->");
    else if (fence) {
      if (/^[>\s]{0,12}([`~]{3,80})$/.exec(start)?.[1].startsWith(fence)) fence = "";
    } else if (start.startsWith("<!--")) comment = !markdown.slice(from, to).includes("-->");
    else if (start) {
      fence = /^[>\s]{0,12}(`{3,12}|~{3,12})/.exec(start)?.[1] ?? "";
      if (fence || /^(?:\||\$\$|[-*_:|\s]{3,80}$)/.test(start)) continue;
      if (++count <= 30) first.push(startOf(markdown.slice(from, to)));
      last.push([from, to]);
      if (last.length > 16) last.shift();
    }
  }
  return { first, last: last.map(([from, to]) => endOf(markdown.slice(from, to))), count };
}
const listed = /^[\s>]{0,40}(?:(?:[-*+]|\d{1,3}[.)])\s|\d{1,3}、)/;
const indent = (raw: string) => /^[\s>]{0,40}/.exec(raw)![0].length;
const spoken = (raw: string) =>
  outward(
    raw.replace(/^\s{0,40}(?:(?:>|#{1,6}|[-*+]|\d{1,3}[.)])\s{1,8}|\[[ x]\]\s{1,8}|\d{1,3}、){0,8}/i, ""),
    width,
  );
const titled = /^\s{0,12}#{1,6}\s/;
const bold = /^\s{0,12}\*\*[^*]+\*\*\s{0,12}$/;
// "临时密码如下：", "## Password" and "密码已经重置。" may have the secret itself on a line below them.
const announces = (raw: string) => {
  // `sensitive` also knows a home folder.
  const s = raw.replace(/\/\S*/g, "").replace(/["'*_`]/g, "");
  return (
    keyed.test(raw) ||
    secret(s) ||
    labelled.test(s) ||
    /\b(?:PIN|token|credentials?)\s{0,12}[:：]\s*$/i.test(s)
  );
};
// What comes after such a line may be the secret: here any longer word, in the next message only a word with digits.
const word = /[a-z\d][\w-]{3}|\d{3}/i;
export const reveals = (about = "", text = "") => word.test(text) && announces(about);
export const digits = (text = "") => value.test(text);
export function tells(markdown: string) {
  const { first, last } = prose(markdown);
  return [...first, ...last].some(announces);
}
const joined = (a: string, b: string) => a + (a && b && !/[：。！？；，、]$/.test(a) ? " " : "") + b;

// The first words that say something.
function opening(lines: string[], max: number): string {
  const known: string[] = [];
  const held = lines.findIndex(announces);
  if (held >= 0) lines = lines.slice(0, held + 1);
  // Of the line itself only a whole sentence is of use.
  const say = (i: number) =>
    (known[i] ??= i === held && !/[。！!.；;]["'*_`\s]*$/.test(lines[i]) ? "" : spoken(lines[i]));
  // "## 结论" and a lone "**结论**" are labels, not outcomes. "**改动：**" announces its list.
  const label = (i: number) =>
    (titled.test(lines[i]) || bold.test(lines[i])) &&
    !/[。！？!?.]\**\s{0,12}$/.test(lines[i]) &&
    !(/[：:]$/.test(say(i)) && listed.test(lines[i + 1] ?? "")) &&
    length(say(i)) < 12;
  const find = (from: number, fits: (i: number) => boolean) =>
    lines.findIndex((_, i) => i >= from && !!say(i) && fits(i));
  const next = (i: number) => find(i + 1, (n) => !titled.test(lines[n]) && !label(n));
  // "做了三件事：" says nothing without what it announces: the next line, or the items of a list.
  const whole = (i: number, room: number) => {
    const text = say(i),
      n = /[：:]$/.test(text) ? next(i) : -1;
    if (n < 0) return text;
    let items = "";
    if (listed.test(lines[n]))
      for (const [k, raw] of lines.entries()) {
        if (k < n || indent(raw) > indent(lines[n])) continue;
        if (!listed.test(raw)) break;
        const item = say(k).replace(/[；，。;,.]{1,8}$/, "");
        const more = items && item ? items + "；" + item : items + item;
        if (length(joined(text, more)) > room) break;
        items = more;
      }
    return joined(text, items || say(n));
  };
  // A quote at the top repeats the question. The answer comes after it.
  let i = find(0, (n) => !label(n) && !/^\s{0,12}>/.test(lines[n]));
  if (i < 0) i = find(0, (n) => !label(n));
  if (i < 0) i = find(0, () => true);
  if (i < 0) return "";
  const text = say(i);
  // "处理好了。" needs the line after it.
  const n = length(text) < 12 && !/[：:]$/.test(text) && !listed.test(lines[i]) ? next(i) : -1;
  const said = n < 0 ? whole(i, max) : joined(text, whole(n, max - length(text) - 1));
  // "Key:" and the line under it are harmless one by one. An alert looks at the whole once more, too.
  return outward(clip(said, max), max);
}
export const lead = (markdown: string, max = 90) => opening(prose(markdown).first, max);

// What may stand under a question to choose from: a list, "A. …", "（1）…", "① …" or "**方案一**：…".
const option = (raw: string) =>
  listed.test(raw) ||
  /^(?: {2,}|\t|[\s>]{0,40}(?:\*\*)?(?:[A-Za-z][.)）、：:]|[（(](?:\d{1,2}|[A-Za-z一二三四五六七八九十])[)）]|[①-⑳]|[^*\s][^*]{0,14}(?:\*\*\s?[：:]|[：:]\*\*)))/.test(
    raw,
  );
// A question that leaves something to decide, unlike "为什么会慢？" with its answer after it.
const choice =
  /是否|[能可]否|要不要|需不需要|行不行|好不好|吗$|还是|哪(?:个|种|一|份|条|版|些|边|家|天|几)|(?:^|[，,：:\s])[你您]|\b(?:should|shall|would|which|may i|can i|do you|want me|ok)\b/i;
// "要我现在发布吗？" and "你选哪个？" can only be for the owner.
const direct =
  /要我|要不要|需要我|是否(?:需要我|批准|同意)|(?:可以.{0,8}|行|同意|批准|允许|确认|好)吗$|你(?:选|定|要|想|看|同意|批准|倾向|希望|打算)|\b(?:should i|shall i|may i|do you want|want me|would you like|which (?:one|option)|ok(?:ay)? to)\b/i;
// "改了什么？" and "怎么用？" open a part of the text when something stands under them.
const told =
  /了(?:什么|哪些|啥|几|多少)|了$|为什么|为何|怎么回事|怎么(?:用|装|跑|看|验证|恢复|回退|启动)|如何(?:用|使|安|验|恢|回|启|运|查)|(?:^|[^样看得])(?:如何|怎么样)$|是什么|什么是|什么意思|有(?:什么|哪些|啥|没有)|(?:哪些|什么).{0,6}没|(?:能|可以|需要)(?:做|干|准备|注意)(?:什么|哪些|啥)|包括(?:什么|哪些)|(?:问题|错)出?在哪|^会(?!议)|\b(?:why|what(?:'s| is| was| were| did| has| have)?\s(?:changed|new|done|left|fixed|i|we|it|this)|how (?:to|it|this|does|did|do i)|(?:does|did) (?:it|this))\b/i;
// What OMP says after its question shows whether it still waits. "不用，重启后自动生效。" is the answer.
const settled =
  /^(?:不(?:用|需要|必)(?!急|着急|赶|等|管|担心)|无需|没必要|(?:(?:不(?:会|行|能|可以)|没有|是|会|能|行|可以|好)[了的]?|no(?: need)?|nope|yes|not yet)\s?(?:[。！，,.!~～]|$))/i;
const answer =
  /^(?!.*的话)(?:不(?!用?(?:急|着急|赶|等|管|担心)|回)|没(?!回|问题|意见|有我)|无需|会|能|是|对|因为|由于|都(?!行|可以|好|听)|已|我(?:已|查|试|看)|(?:yes|nope|no|not|because)\b(?! rush)|it\b(?!.{0,8}\byou))/i;
// "回复 1 就行。" asks for one, whatever the question was.
const reply =
  /回复|回(?:我|个|一)|告诉|说一声|[等由听看]你|你来?(?:定|选|说了算|决定|确认|点头)|选(?:一|哪|好)|我就|[不没]回|\b(?:reply|let me know|tell me|say|your call|up to you)\b/i;
// "我建议选 1。" leaves it to the owner.
const turn =
  /[你您]|默认|不急|的话|[也都就]行|再(?:改|说|动|做|发)|我(?:会|先|再|建议|倾向|推荐|偏向)|\b(?:your?|no rush|otherwise|by default|i(?:'d|'ll| will| would| can| suggest| recommend))\b/i;
// "有问题随时告诉我。" and a smile say nothing about it, nor does a remark in brackets.
const polite =
  /^(?:[（(][^（）()]{1,30}[）)]|[\p{Extended_Pictographic}\u200d\ufe0f]{1,8}|(?:如果?|若)?(?:还?有|遇到)[^，,。]{0,6}(?:问题|疑问|需要).{0,16}|谢谢.{0,6}|thanks?\b.{0,12}|(?:if|let me know if) you (?:have|need)\b.{0,60})$/iu;
// Letters take half the room of Chinese characters.
const wide = (s: string) => [...s].reduce((n, c) => n + (c > "\u2e7f" ? 2 : 1), 0);
const bare = (ask: string) => ask.replace(/[？?*_\s]{1,12}$/, "");
// Whether the owner still has to answer. `part`: the question is a heading or quoted.
function waits(ask: string, remark: string, options: boolean, part: boolean) {
  if (!remark && !options) return true;
  const calls = reply.test(remark),
    q = bare(ask),
    clear = !part && direct.test(q);
  if (settled.test(remark) || (remark && q.includes(remark.replace(/[。.！!\s]{1,4}$/, "")))) return false;
  // One sentence of up to 20 Chinese characters or 40 letters, more when either turns to the owner.
  if (wide(remark) > (calls || clear ? 240 : options || turn.test(remark) ? 80 : 40)) return false;
  if (clear) return true;
  if (answer.test(remark)) return false;
  if (part || told.test(q)) return calls;
  return options || calls || choice.test(q) || turn.test(remark);
}
// An English full stop may be part of a name, so it ends a sentence only before a word that opens a question.
const sentence =
  /(?<=[。！!？?；;])|(?<=\.)\s(?=(?:should|shall|would|could|can|may|do|does|did|is|are|was|were|will|have|has|what|which|who|when|where|why|how|want|any)\b)/i;
// The question a reply ends with, its line, and what that line says before it. Options
// under it do not hide it, nor does a short remark after it, on the same line or below.
function asking({ first, last, count }: Prose, max: number) {
  const none = { ask: "", at: count, before: "" };
  // A question mark in an address or in code asks nothing.
  const lines = last.map((l) =>
    l.replace(/https?:\/\/[^\s)）」]+|\]\([^)]*\)|`[^`]*`/g, (s) => s.replaceAll("?", "-")),
  );
  const mark = (n: number) => /([？?]["”’」』）)*_\s]{0,12})([^？?]{0,80})$/.exec(lines[n] ?? "");
  let i = last.length - 1;
  const after: string[] = [];
  while (i > 0 && after.length < 3 && !mark(i) && !option(last[i])) after.unshift(last[i--]);
  const bottom = i;
  while (i > 0 && option(last[i]) && !mark(i)) i--;
  const options = i < bottom;
  // "可以选：" may stand between the two.
  if (options && i > 0 && !mark(i) && /[：:][*\s]{0,4}$/.test(last[i])) i--;
  const end = mark(i);
  if (!end) return none;
  const remark = [end[2], ...after]
    .map((l) => l.replace(/[*_`>]/g, "").trim())
    .filter((l) => l && !polite.test(l))
    .join(" ");
  const part =
    titled.test(last[i]) || /["”’」』]/.test(end[1]) || (bold.test(last[i]) && !options && !!after.length);
  // Without its mark, which a link in front of it would take along.
  const raw = last[i].slice(0, end.index),
    at = count - last.length + i;
  // "新的是 Tiger26，可以吗？" after a line about a password. In plain words it may go.
  const shut = word.test(raw) && [...first.slice(0, at), ...last.slice(0, i)].some(announces);
  const text = shut ? "" : spoken(raw),
    sign = text ? end[1].replace(/[*_\s]/g, "") : "";
  const parts = (text || raw).split(sentence),
    // English letters take half the room of Chinese characters.
    room = (s: string) => (/[\u2e80-\uffef]/.test(s) ? max : max * 2) - length(sign),
    fits = (s: string) => !!s.trim() && length(s.trim()) <= room(s);
  let ask = parts.pop()!;
  if (!waits(ask, remark, options, part)) return none;
  // A question that has to stay on the Mac is still a question.
  if (!text) ask = /[\p{L}\p{N}]/u.test(ask) ? "…" : "";
  else if (!fits(ask)) ask = ask.split(/(?<=\.)\s/).at(-1)!;
  // "要剔除吗？还是保留？" is one question.
  else while (/[？?]$/.test(parts.at(-1) ?? "") && fits(parts.at(-1) + ask)) ask = parts.pop() + ask;
  const rest = text.slice(0, text.length - ask.length);
  // Too long for an alert it is part of the text, unless it can only be for the owner.
  if (!ask.trim() || (!fits(ask) && !direct.test(bare(ask)))) return none;
  if (!fits(ask)) ask = clip(ask.trim(), room(ask));
  // Of a long line only both ends are here. The question is not in the first one.
  const before = first[at] === last[i] ? rest.replace(/[；;，,、\s]{1,8}$/, "") : (first[at] ?? "");
  return { ask: ask.trim() + sign, at, before };
}
// Longer than this, a question at the end belongs to the text. Nobody waits for an answer to it.
const askMax = 60;
export const closing = (markdown: string, max = askMax) => asking(prose(markdown), max).ask;
// Under a question the result is shorter, so that both are on the lock screen.
export const resultMax = 60;
// What a reply comes to: the question it ends with, and its first words without that.
export function gist(markdown: string) {
  const all = prose(markdown),
    { ask, at, before } = asking(all, askMax);
  const line = ask ? opening([...all.first.slice(0, at), before], resultMax) : opening(all.first, 90);
  // "运行方法：" with nothing but code after it says nothing.
  return { ask, line: line.replace(/(?:^|[，,]|(?<=[。！？!?；;]))[^。！？!?；;，,]{0,11}[：:]$/, "") };
}
