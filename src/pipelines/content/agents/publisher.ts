// ─────────────────────────────────────────────────────────────────────────────
// PUBLISHER AGENT
// Renders final article to file (markdown/HTML/JSON).
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { config } from "../../../config.js";
import { renderHTML, renderMarkdown } from "../helpers.js";

export const PublisherAgent: Agent = {
  name: "PublisherAgent",
  inputTopics: ["seo.done"],
  outputTopic: "published",

  async process(content: Record<string, unknown>, _ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const draft = typed.draft as Record<string, unknown> | undefined;
    const seo = typed.seo as Record<string, unknown> | undefined;
    const topic = String(typed.topic || "article");
    const outputFormat = String(typed.outputFormat || "markdown");

    // Guard: if SEO step was skipped, use defaults
    const seoPkg = seo || {
      primaryKeyword: topic,
      secondaryKeywords: [],
      metaTitle: draft?.title || "Untitled",
      metaDescription: "",
      slug: (draft?.title || "article")
        .toString()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/-+$/, ""),
      altTextSuggestions: [],
      internalLinkPlaceholders: [],
    };

    // Import fs and path dynamically (same pattern as original)
    const { default: fs } = await import("node:fs/promises");
    const { default: path } = await import("node:path");

    await fs.mkdir(config.OUTPUT_DIR, { recursive: true });

    let rendered: string;
    let filename: string;

    if (outputFormat === "html") {
      rendered = renderHTML(draft || {}, seoPkg as Record<string, unknown>);
      filename = `${seoPkg.slug}.html`;
    } else if (outputFormat === "json") {
      rendered = JSON.stringify({ draft, seo: seoPkg }, null, 2);
      filename = `${seoPkg.slug}.json`;
    } else {
      rendered = renderMarkdown(draft || {}, seoPkg as Record<string, unknown>);
      filename = `${seoPkg.slug}.md`;
    }

    const outputPath = path.join(config.OUTPUT_DIR, filename);
    await fs.writeFile(outputPath, rendered, "utf8");

    console.log(`[PublisherAgent] 📄  Saved: ${outputPath}`);
    console.log(`[PublisherAgent] 📊  Word count: ${draft?.wordCount || "N/A"}`);
    console.log(`[PublisherAgent] 🔑  Primary keyword: "${seoPkg.primaryKeyword}"`);

    return {
      patch: {
        publishedAt: new Date().toISOString(),
        outputPath,
        outputFormat,
        finalWordCount: draft?.wordCount,
      },
    };
  },
};
