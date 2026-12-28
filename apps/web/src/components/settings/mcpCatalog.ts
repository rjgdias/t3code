import type { McpCatalogSetup } from "@t3tools/client-runtime/mcp-catalog";
import { msg } from "gt-react";

export interface McpCatalogEntry {
  /** Also the name the server is saved under. */
  readonly id: string;
  /** The product's own name, which isn't translated. */
  readonly name: string;
  readonly description: string;
  readonly searchTerms: string;
  readonly setup: McpCatalogSetup;
  /** The service's own page that states this address or command, and when it was last read. */
  readonly source: string;
  readonly checkedAt: string;
  /** Where the user makes the key an `access: "key"` service asks for. */
  readonly keyHelp?: string;
}

const checkedAt = "2026-12-28";

/** Official servers only, each checked against its maker's documentation. The first ones are suggested. */
export const MCP_CATALOG: ReadonlyArray<McpCatalogEntry> = [
  {
    id: "github",
    name: "GitHub",
    description: msg("Search code and work with repositories, issues and pull requests."),
    searchTerms: msg("code repository pull request issues git"),
    setup: {
      access: "key",
      url: "https://api.githubcopilot.com/mcp/",
      header: "Authorization",
      scheme: "Bearer",
    },
    source: "https://github.com/github/github-mcp-server",
    checkedAt,
    keyHelp:
      "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens",
  },
  {
    id: "notion",
    name: "Notion",
    description: msg("Find, read and update your pages and databases."),
    searchTerms: msg("notes documents wiki pages database"),
    setup: { access: "oauth", url: "https://mcp.notion.com/mcp" },
    source: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
    checkedAt,
  },
  {
    id: "context7",
    name: "Context7",
    description: msg("Bring in current documentation for the libraries you use."),
    searchTerms: msg("library documentation docs examples"),
    setup: { access: "none", url: "https://mcp.context7.com/mcp" },
    source: "https://context7.com/docs/resources/all-clients",
    checkedAt,
  },
  {
    id: "playwright",
    name: "Playwright",
    description: msg("Open pages in a browser, click, fill in forms and test sites."),
    searchTerms: msg("browser automation testing website"),
    setup: {
      access: "command",
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
      package: "@playwright/mcp",
    },
    source: "https://playwright.dev/mcp/installation",
    checkedAt,
  },
  {
    id: "linear",
    name: "Linear",
    description: msg("Find and update your team's issues and projects."),
    searchTerms: msg("tasks issues projects planning"),
    setup: { access: "oauth", url: "https://mcp.linear.app/mcp" },
    source: "https://linear.app/docs/mcp",
    checkedAt,
  },
  {
    id: "sentry",
    name: "Sentry",
    description: msg("Look into the errors your apps report."),
    searchTerms: msg("errors crashes monitoring logs"),
    setup: { access: "oauth", url: "https://mcp.sentry.dev/mcp" },
    source: "https://mcp.sentry.dev/llms.txt",
    checkedAt,
  },
  {
    id: "supabase",
    name: "Supabase",
    description: msg("Look up your projects and databases, without changing them."),
    searchTerms: msg("database postgres sql backend"),
    setup: { access: "oauth", url: "https://mcp.supabase.com/mcp?read_only=true" },
    source: "https://supabase.com/docs/guides/ai-tools/mcp",
    checkedAt,
  },
  {
    id: "stripe",
    name: "Stripe",
    description: msg("Look up customers, payments and Stripe's documentation."),
    searchTerms: msg("payments billing customers invoices subscriptions"),
    setup: { access: "oauth", url: "https://mcp.stripe.com" },
    source: "https://docs.stripe.com/mcp",
    checkedAt,
  },
  {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    description: msg("Search Cloudflare's documentation."),
    searchTerms: msg("workers hosting dns documentation"),
    setup: { access: "none", url: "https://docs.mcp.cloudflare.com/mcp" },
    source:
      "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
    checkedAt,
  },
  {
    id: "microsoft-learn",
    name: "Microsoft Learn",
    description: msg("Search the documentation for Microsoft and Azure products."),
    searchTerms: msg("azure windows dotnet documentation"),
    setup: { access: "none", url: "https://learn.microsoft.com/api/mcp" },
    source: "https://learn.microsoft.com/en-us/training/support/mcp",
    checkedAt,
  },
  {
    id: "hugging-face",
    name: "Hugging Face",
    description: msg("Find AI models, datasets and demos."),
    searchTerms: msg("models datasets machine learning papers"),
    setup: { access: "oauth", url: "https://huggingface.co/mcp?login" },
    source: "https://huggingface.co/docs/hub/agents-overview",
    checkedAt,
  },
  {
    id: "chrome-devtools",
    name: "Chrome DevTools",
    description: msg("Inspect pages in Chrome to find errors and what makes them slow."),
    searchTerms: msg("browser debugging performance network console"),
    setup: {
      access: "command",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest"],
      package: "chrome-devtools-mcp",
    },
    source: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    checkedAt,
  },
];
