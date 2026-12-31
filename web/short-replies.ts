import { isEnglish } from "./locale.ts";
import { $, el } from "./render.ts";

// What an owner most often writes when OMP has finished and waits for a word. They go to OMP as
// they stand here, so each has its own English and none is taken from the labels of the page.
const answers = [
  ["可以，开始吧", "Yes, go ahead"],
  ["继续", "Continue"],
  ["可以", "OK"],
  ["批准", "Approve"],
] as const;

// A row under the last reply. A tap puts the words into the field, a second tap takes them out
// again. It never sends: that stays the owner's own tap.
export function shortReplies(o: { room: () => string; text: () => string; fill: (text: string) => void }) {
  const strip = $("shortReplies");
  // What a tap has put into the field of a session. The same words typed by hand are the owner's.
  const placed = new Map<string, string>();
  let drawn = "";
  const words = (): string[] => answers.map(([zh, en]) => (isEnglish() ? en : zh));
  const mine = () => !!o.text() && placed.get(o.room()) === o.text();
  return {
    // Nothing that the owner wrote is in the field: it is empty, or holds what a tap put there.
    free: () => !o.text() || mine(),
    sync(show: boolean) {
      if (!mine()) placed.delete(o.room());
      strip.hidden = !show;
      if (!show) return;
      const now = mine() ? o.text() : "",
        all = words(),
        key = all.join("\n") + "\0" + now;
      if (key === drawn) return;
      drawn = key;
      strip.setAttribute("aria-label", isEnglish() ? "Short answers" : "短回复");
      strip.replaceChildren(
        ...all.map((text) => {
          const b = el("button", "", text);
          b.type = "button";
          b.setAttribute("aria-pressed", String(text === now));
          b.onclick = () => {
            const back = mine() && text === o.text();
            if (back) placed.delete(o.room());
            else placed.set(o.room(), text);
            o.fill(back ? "" : text);
          };
          return b;
        }),
      );
    },
  };
}
