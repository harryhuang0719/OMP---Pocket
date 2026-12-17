import { resolve } from "node:path";

// Keep notices with both the served JS and the single-file offline demo, even
// when a reader copies the HTML without the rest of the repository.
export async function browserLicense() {
  const notices = [
    ["OMP Pocket", "LICENSE"],
    ["Oh My Pi icon", "web/omp/LICENSE"],
    ["fflate", "node_modules/fflate/LICENSE"],
    ["temml", "node_modules/temml/LICENSE"],
  ] as const;
  return (
    await Promise.all(
      notices.map(async ([name, file]) => {
        const license = await Bun.file(resolve(import.meta.dir, "..", file)).text();
        return "/*! " + name + "\n" + license.replaceAll("*/", "* /") + "*/\n";
      }),
    )
  ).join("");
}
