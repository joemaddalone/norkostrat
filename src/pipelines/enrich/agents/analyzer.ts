// ─────────────────────────────────────────────────────────────────────────────
// ANALYZER AGENT
// Analyzes raw text: word count, char count, language guess, sentiment hint.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentResult } from "../../../types/index.js";

export const AnalyzerAgent: Agent = {
  name: "AnalyzerAgent",
  inputTopics: ["enrich.input"],
  outputTopic: "enrich.analyzed",

  async process(content: Record<string, unknown>): Promise<AgentResult> {
    const rawText = String(content.rawText ?? "");

    const words = rawText.split(/\s+/).filter(Boolean);
    const chars = rawText.length;
    const lines = rawText.split("\n").length;
    const sentences = rawText.split(/[.!?]+/).filter(Boolean).length;

    // Simple language guess based on common words
    const lower = rawText.toLowerCase();
    let language = "en"; // default
    if (/\b(le|la|los|las|el|una|de|del|en|con)\b/.test(lower)) language = "es";
    else if (/\b(der|die|das|und|ist|ein|eine|von|dem)\b/.test(lower)) language = "de";
    else if (/\b(le|la|les|des|un|une|de|du|et|est|dans)\b/.test(lower)) language = "fr";

    // Simple sentiment hint
    const positiveWords = ["good", "great", "excellent", "amazing", "love", "best", "happy", "wonderful", "fantastic", "brilliant"];
    const negativeWords = ["bad", "terrible", "awful", "hate", "worst", "sad", "horrible", "poor", "disappointing", "ugly"];
    let sentiment = "neutral";
    let posCount = 0, negCount = 0;
    for (const w of words) {
      const clean = w.toLowerCase().replace(/[^a-z]/g, "");
      if (positiveWords.includes(clean)) posCount++;
      if (negativeWords.includes(clean)) negCount++;
    }
    if (posCount > negCount) sentiment = "positive";
    else if (negCount > posCount) sentiment = "negative";

    return {
      patch: {
        analysis: {
          wordCount: words.length,
          charCount: chars,
          lineCount: lines,
          sentenceCount: sentences,
          language,
          sentiment,
          positiveWordCount: posCount,
          negativeWordCount: negCount,
        },
      },
    };
  },
};
