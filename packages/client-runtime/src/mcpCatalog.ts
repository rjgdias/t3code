import {
  suggestMcpServerName,
  type McpServerConfig,
  type McpServerTransport,
} from "@t3tools/contracts/agentTools";

/** How a catalog service is reached, and what adding it asks for. */
export type McpCatalogSetup =
  | { readonly access: "none" | "oauth"; readonly url: string }
  /** `scheme` goes before the pasted key in the header, as in `Bearer`. */
  | {
      readonly access: "key";
      readonly url: string;
      readonly header: string;
      readonly scheme?: string;
    }
  /** Runs on the environment, so the user confirms the exact command. `package` identifies it. */
  | {
      readonly access: "command";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly package: string;
    };

const address = (url: string) => {
  try {
    const { protocol, host, pathname } = new URL(url);
    return `${protocol}//${host}${pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
};

/**
 * A server may add options in its query, such as a project. Options the catalog sets, such as
 * read-only access, must be there, since the catalog's description promises them.
 */
const hasOptionsOf = (url: string, expected: string) => {
  const options = new URL(url).searchParams;
  return [...new URL(expected).searchParams].every(([name, value]) => options.get(name) === value);
};

function isSameService(setup: McpCatalogSetup, transport: McpServerTransport): boolean {
  if (setup.access === "command") {
    return (
      transport.type === "stdio" &&
      transport.args.some((arg) => arg === setup.package || arg.startsWith(`${setup.package}@`))
    );
  }
  return (
    transport.type === "http" &&
    address(transport.url) === address(setup.url) &&
    hasOptionsOf(transport.url, setup.url)
  );
}

/** The server already set up for this service, whatever the user named it. */
export function installedCatalogServer(
  setup: McpCatalogSetup,
  servers: Readonly<Record<string, McpServerConfig>>,
): { readonly name: string; readonly enabled: boolean } | undefined {
  const matches = Object.entries(servers).filter(([, { transport }]) =>
    isSameService(setup, transport),
  );
  const [name, server] = matches.find(([, { enabled }]) => enabled) ?? matches[0] ?? [];
  return name === undefined || server === undefined ? undefined : { name, enabled: server.enabled };
}

/** The key as the header needs it. People paste it with the scheme too, which isn't doubled. */
function headerValue(key: string, scheme: string | undefined) {
  const value = key.trim();
  if (scheme === undefined) return value;
  return value.toLowerCase().startsWith(`${scheme.toLowerCase()} `) ? value : `${scheme} ${value}`;
}

/** The server to save, under a name no other server has, so nothing saved is replaced. */
export function catalogServer(
  id: string,
  setup: McpCatalogSetup,
  servers: Readonly<Record<string, McpServerConfig>>,
  key = "",
): { readonly name: string; readonly config: McpServerConfig } {
  const transport: McpServerTransport =
    setup.access === "command"
      ? { type: "stdio", command: setup.command, args: [...setup.args], env: [] }
      : {
          type: "http",
          url: setup.url,
          headers:
            setup.access === "key"
              ? [
                  {
                    name: setup.header,
                    value: headerValue(key, setup.scheme),
                    sensitive: true,
                  },
                ]
              : [],
        };
  return {
    name: suggestMcpServerName(id, new Set(Object.keys(servers))),
    config: { enabled: true, transport },
  };
}
