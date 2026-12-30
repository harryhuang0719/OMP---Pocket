// Where a part of the program is that the page loads only when something needs it. The name that the
// computer put into the page changes with the part, so the phone may keep it.
let plain = false;
export function programFile(name: string) {
  if (plain) return "/" + name;
  const named =
    document.querySelector<HTMLMetaElement>('meta[name="pocket-files"]')?.content.split(" ") ?? [];
  return named.find((path) => path.endsWith("/" + name)) ?? "/" + name;
}
// The computer has another version than this page. Every version has the parts under their plain names.
export function otherVersion() {
  plain = true;
}
