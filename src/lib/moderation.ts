const PROHIBITED_TERMS = [
  "fuck", "shit", "bitch", "asshole", "bastard", "scam", "phishing", "kill yourself",
];

export function scanContent(input: string): { blocked: boolean; matchedCount: number } {
  const normalized = input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[@$!130]/g, (ch) => ({ "@": "a", $: "s", "!": "i", "1": "i", "3": "e", "0": "o" }[ch] || ch));

  let matchedCount = 0;
  for (const term of PROHIBITED_TERMS) {
    if (normalized.includes(term)) {
      matchedCount += 1;
    }
  }
  return { blocked: matchedCount > 0, matchedCount };
}
