// Shell messages only. Never use the operator's locale to change a browser
// preference, client protocol, command name or model response.
const { OMP_POCKET_LANG, LC_ALL, LC_MESSAGES, LANG } = process.env;
const override = OMP_POCKET_LANG?.trim().toLowerCase();
const english =
  override === "en" ||
  (override !== "zh" && !/^(?:zh|cmn|yue)(?:[-_.]|$)/i.test(LC_ALL || LC_MESSAGES || LANG || "zh"));
export const cliText = (zh: string, en: string) => (english ? en : zh);
