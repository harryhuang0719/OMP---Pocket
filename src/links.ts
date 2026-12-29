// What a reply may turn into something to tap: a web address, or a file it names.
// Pure rules, shared by the page (what looks tappable) and the host (what it hands out).
export const outputFormats =
  /\.(pdf|png|jpe?g|webp|gif|heic|heif|avif|docx|xlsx|pptx|md|txt|csv|tsv|zip|json|py|tsx?|jsx?|swift|go|rs|css|sql)$/i;
const openable = (name: string) => outputFormats.test(name) || /\.html?$/i.test(name);
const unsafe = /[\x00-\x1f\x7f\\\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

// Names, not contents. A file called like a key stays on the computer even when a reply names it.
const secret =
  /(?:^|[^a-z])(?:passwords?|passwd|secrets?|credentials?|private[-_. ]?keys?|api[-_. ]?keys?|id[-_](?:rsa|dsa|ecdsa|ed25519)|keychain|keystore|mnemonic|seed[-_. ]?phrase|recovery[-_. ]?codes?|service[-_. ]?account)(?:[^a-z]|$)|密码|密钥|私钥|口令|助记词|恢复码/i;
const secretData = /(?:^|[^a-z])(?:tokens?|o?auth|cookies?)\.(?:json|txt|csv|tsv|zip|sql|xlsx|md)$/i;
const program = /\.(?:py|tsx?|jsx?|swift|go|rs|css|html?)$/i;
export function privatePath(path: string) {
  const parts = path.split("/").filter((s) => s && s !== "." && s !== "..");
  // serviceAccountKey.json is one as well. PasswordField.tsx is program text about one.
  const words = parts.map((s) =>
    program.test(s) ? s : s.replace(/([a-z\d])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2"),
  );
  return (
    parts.some((s, i) => /^[.\s]/.test(s) || secret.test(s) || secret.test(words[i])) ||
    secretData.test(parts.at(-1) ?? "") ||
    secretData.test(words.at(-1) ?? "")
  );
}
// Whether the text gives this path as a whole, the way pieces() finds one: the target of a link,
// or code. "report.md" is not what "docs/report.md" names.
export function givesPath(text: string, path: string) {
  for (let at = path ? text.indexOf(path) : -1; at >= 0; at = text.indexOf(path, at + 1)) {
    const end = at + path.length;
    if (
      /[(<`][ \t]*$/.test(text.slice(Math.max(0, at - 9), at)) &&
      /^[ \t]*[)>`"']/.test(text.slice(end, end + 9))
    )
      return true;
  }
  return false;
}

// One written path can carry a line number, an anchor or percent-encoding. The literal
// name comes first: a file may really be called that.
export function readings(raw: string): string[] {
  let text = raw.trim();
  if (/^file:/i.test(text)) {
    const local = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(text);
    if (!local) return [];
    text = local[1];
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return [];
  const bare = (s: string) => s.replace(/#[^/]*$/, "").replace(/:\d+(?:[:-]\d+)*$/, "");
  const decoded = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const forms = [text, bare(text), decoded(text), decoded(bare(text))];
  if (forms.some((s) => unsafe.test(s) || s.length > 1024)) return [];
  return [...new Set(forms)].filter(openable);
}

// This computer's own addresses lead nowhere on a phone. An address with a user name can
// pass for another site.
const ownMachine = /^(?:localhost|.*\.localhost|0\.0\.0\.0|127(?:\.\d+){3}|\[::1?\])$/i;
export function webAddress(raw: string): URL | undefined {
  if (raw.length > 2048 || !/^https?:\/\/[^/]/i.test(raw) || unsafe.test(raw) || /[\s<>"`]/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password || !url.hostname || ownMachine.test(url.hostname)) return;
    return url;
  } catch {}
}

export type Piece =
  | string
  | { kind: "code"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "web"; label: string; url: URL; code?: true }
  | { kind: "file"; label: string; path: string; code?: true };

// A formula is passed on whole, also one that the page then shows as plain text.
const formula =
  "(?<!\\\\)(?:\\$\\$[\\s\\S]{1,768}?\\$\\$|\\\\\\[[\\s\\S]{1,768}?\\\\\\]|\\\\\\([^\\n]{1,768}?\\\\\\)|" +
  "\\$(?![\\s$])(?=[^$\\n]*\\\\)[^$\\n]{1,384}(?<![\\s\\\\])\\$(?![\\d$]))";
const tokens = new RegExp(
  [
    formula,
    "`([^`\\n]{1,240})`",
    "\\*\\*([^*\\n]{1,1600})\\*\\*",
    "(?<!\\\\)(!?)\\[((?:\\\\.|[^\\[\\]\\\\\\n]|\\[[^\\[\\]\\n]*\\]){0,400})\\]\\((<[^<>\\n]{1,1024}>|(?:[^()\\n]|\\([^()\\n]*\\)){1,1200})\\)",
    "<(https?://[^\\s<>]{1,2048})>",
    '(?<![A-Za-z0-9_@/])(https?://[^\\s<>"`|，。；：！？、（）【】「」『』《》…]{1,2048})',
  ].join("|"),
  "gi",
);
function trimmed(address: string) {
  for (;;) {
    const last = address.at(-1)!;
    const open = address.split("(").length,
      close = address.split(")").length;
    if (!/[.,;:!?*_~'\]]/.test(last) && !(last === ")" && close > open)) return address;
    address = address.slice(0, -1);
  }
}
const codePath = (text: string) =>
  text.includes("/") &&
  !/[*?{}|<>"$=]|:\/\/|^-/.test(text) &&
  (!/\s/.test(text) || /^(?:~|\.{1,2})?\//.test(text));

export function pieces(src: string, files: boolean, links = true): Piece[] {
  const out: Piece[] = [];
  const add = (p: Piece) => {
    if (typeof p === "string" && typeof out.at(-1) === "string") out[out.length - 1] += p;
    else if (p) out.push(p);
  };
  const local = (path: string) => files && readings(path).length > 0 && !privatePath(path);
  let from = 0;
  for (const m of src.matchAll(tokens)) {
    add(src.slice(from, m.index));
    from = m.index + m[0].length;
    const [whole, code, bold, picture, label, target, auto, naked] = m;
    if ((code ?? bold ?? target ?? auto ?? naked) === undefined) add(whole);
    else if (code !== undefined) {
      const url = links ? webAddress(code) : undefined;
      if (url) add({ kind: "web", label: code, url, code: true });
      else if (links && codePath(code) && local(code))
        add({ kind: "file", label: code, path: code, code: true });
      else add({ kind: "code", text: code });
    } else if (bold !== undefined) add({ kind: "bold", text: bold });
    else if (target !== undefined) {
      const path = target.startsWith("<")
        ? target.slice(1, -1)
        : target.trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, "");
      const name = label.trim() || (picture ? path.split("/").at(-1)! : "");
      const url = links && name ? webAddress(path) : undefined;
      if (url) add({ kind: "web", label: name, url });
      else if (links && name && local(path)) add({ kind: "file", label: name, path });
      else {
        // Not a link after all. Code inside the brackets still is code.
        const start = whole.indexOf("[") + 1;
        add(whole.slice(0, start));
        for (const p of pieces(label, false, false)) add(p);
        add(whole.slice(start + label.length));
      }
    } else {
      const address = auto ?? trimmed(naked);
      const url = links ? webAddress(address) : undefined;
      if (url) add({ kind: "web", label: address, url });
      else add(auto === undefined ? address : whole);
      if (auto === undefined) from = m.index + address.length;
    }
  }
  add(src.slice(from));
  return out;
}
