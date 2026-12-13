import path from "node:path";
import { pathToFileURL } from "node:url";

const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];
const SRC_ROOT = path.resolve(process.cwd(), "src");

export async function resolve(specifier, context, nextResolve) {
  let targetSpecifier = specifier;
  let isAliased = false;

  if (specifier.startsWith("@/")) {
    const absPath = path.join(SRC_ROOT, specifier.slice(2));
    targetSpecifier = pathToFileURL(absPath).href;
    isAliased = true;
  }

  try {
    return await nextResolve(targetSpecifier, context);
  } catch (error) {
    const isRelativeOrAliased =
      isAliased || specifier.startsWith("./") || specifier.startsWith("../");
    const resolvableCode =
      error?.code === "ERR_MODULE_NOT_FOUND" || error?.code === "ERR_UNSUPPORTED_DIR_IMPORT";
    if (!resolvableCode || !isRelativeOrAliased) throw error;

    for (const suffix of EXTENSIONS) {
      try {
        return await nextResolve(targetSpecifier + suffix, context);
      } catch {
        // try the next candidate extension
      }
    }
    throw error;
  }
}
