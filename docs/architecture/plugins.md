# Plugins

Settings › Plugins › Packs installs plugins in [Claude Code's format](https://code.claude.com/docs/en/plugins-reference) from a public GitHub repository (`packages/agent-core/src/plugins.ts`).

## What is read

- `.claude-plugin/marketplace.json`: the plugins it lists with a path inside the same repository. Entries with another source type (`github`, `npm`, …) are skipped.
- Otherwise the address itself is one plugin: `.claude-plugin/plugin.json` (optional), `skills/`, `commands/`, `.mcp.json`.

## What is installed

| Part                           | Becomes                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `skills/<name>/`               | A skill in `<agentDir>/skills`; `${CLAUDE_PLUGIN_ROOT}` in its Markdown is replaced with the plugin's folder |
| `commands/<name>.md`           | A skill the person invokes (`disable-model-invocation: true`)                                                |
| MCP server with an `https` URL | An entry in `mcp.json`; headers and OAuth settings of the plugin are not copied                              |
| Hooks, agents, stdio servers   | Nothing; the preview says they are left out                                                                  |

A skill is installed as `<plugin>-<skill>` (unchanged when it already starts with the plugin's name), and `/<plugin>:<skill>` mentions in the plugin's Markdown become `/skill:<plugin>-<skill>`, so two plugins that both have `configure` stay apart.

A plugin whose name another repository already took is installed as `<name>-<owner>`. A connection two plugins list is added once and removed with the last of them.

## Where a plugin is used

`plugins.json` records a `scope` per plugin: `everywhere` (also when missing), or lists of agent ids and workspace ids. A conversation gets a plugin that is in its agent's or its workspace's list (`pluginRule` in `@workspace/shared`). For the plugin's skills and connections this replaces the agent's `skills` and `mcpServers` lists; the agent's tool permissions still apply. The choice is stored in the app's data, never in the workspace folder.

The plugin's files are kept in `<agentDir>/plugins/<name>/`, and `<agentDir>/plugins.json` records what each plugin added. A skill whose name is taken, or a server whose address is already configured, is left as it is and not recorded, so removing the plugin keeps it.

Commands: `list_plugins`, `preview_plugin_source`, `install_plugin`, `remove_plugin`. All but the list are refused from a paired device.

## Not yet

Updating an installed plugin (remove and add again), `~~category` placeholders, plugin `userConfig`, Google servers that need the app's OAuth client, and OpenAI's plugin format.
