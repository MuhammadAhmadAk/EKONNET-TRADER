const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
    const resolvableCode =
      error?.code === "ERR_MODULE_NOT_FOUND" || error?.code === "ERR_UNSUPPORTED_DIR_IMPORT";
    if (!resolvableCode || !isRelative) throw error;

    for (const suffix of EXTENSIONS) {
      try {
        return await nextResolve(specifier + suffix, context);
      } catch {
        // try the next candidate extension
      }
    }
    throw error;
  }
}
