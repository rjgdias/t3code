import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { describe, expect, it } from "vite-plus/test";

import { catalogServer, installedCatalogServer, type McpCatalogSetup } from "./mcpCatalog.ts";

const http = (url: string, enabled = true): McpServerConfig => ({
  enabled,
  transport: { type: "http", url, headers: [] },
});

describe("MCP catalog", () => {
  it("recognises a service added by hand under another name", () => {
    const linear: McpCatalogSetup = { access: "oauth", url: "https://mcp.linear.app/mcp" };
    const browser: McpCatalogSetup = {
      access: "command",
      command: "npx",
      args: ["@playwright/mcp@latest"],
      package: "@playwright/mcp",
    };
    const servers: Record<string, McpServerConfig> = {
      tarefas: http("https://MCP.linear.app/mcp/?team=a", false),
      navegador: {
        enabled: true,
        transport: { type: "stdio", command: "bunx", args: ["@playwright/mcp@1.0.0"], env: [] },
      },
    };
    expect(installedCatalogServer(linear, servers)).toEqual({ name: "tarefas", enabled: false });
    expect(installedCatalogServer(browser, servers)).toEqual({ name: "navegador", enabled: true });
    expect(
      installedCatalogServer(linear, { other: http("https://mcp.linear.app.evil.example/mcp") }),
    ).toBeUndefined();
  });

  it("doesn't pass off a server that can write as the catalog's read-only one", () => {
    const url = "https://mcp.supabase.com/mcp?read_only=true";
    const supabase: McpCatalogSetup = { access: "oauth", url };
    for (const query of ["", "?project_ref=a", "?read_only=false"]) {
      const servers = { banco: http(`https://mcp.supabase.com/mcp${query}`) };
      expect(installedCatalogServer(supabase, servers)).toBeUndefined();
    }
    const servers = { banco: http(`${url}&project_ref=a`) };
    expect(installedCatalogServer(supabase, servers)).toEqual({ name: "banco", enabled: true });
  });

  it("saves a pasted key as a secret, under a name that replaces no other server", () => {
    const setup: McpCatalogSetup = {
      access: "key",
      url: "https://api.example.com/mcp",
      header: "Authorization",
      scheme: "Bearer",
    };
    const servers = { github: http("https://other.example/mcp") };
    for (const pasted of [" token-1 ", "bearer token-1"]) {
      const { name, config } = catalogServer("github", setup, servers, pasted);
      expect(name).toBe("github-2");
      expect(config.transport).toMatchObject({
        headers: [
          {
            name: "Authorization",
            value: expect.stringMatching(/^bearer token-1$/i),
            sensitive: true,
          },
        ],
      });
    }
  });
});
