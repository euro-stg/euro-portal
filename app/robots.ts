import type { MetadataRoute } from "next";

// Portal internal: tidak untuk di-crawl mesin pencari maupun crawler AI.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: ["GPTBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "anthropic-ai", "Google-Extended", "CCBot", "PerplexityBot"], disallow: "/" },
      { userAgent: "*", disallow: "/" },
    ],
  };
}
