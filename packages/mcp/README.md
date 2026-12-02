# MCP server

`lesscode-mcp` is a stdio MCP server. Coding agents call it before writing new code or adding a dependency. It runs under Node 24 or later with no build step.

Register it with Claude Code from the repository you want searched (the optional argument is the repository root and defaults to the current directory):

```sh
claude mcp add lesscode -- node /path/to/lesscode/packages/mcp/src/main.ts
```

## Tools

`find_existing_code` takes `query` (what the new code should do), an optional `kind` (a symbol kind such as `function`, `class` or `type`) and an optional `limit`. It updates the symbol index incrementally, then returns a JSON array of hits ranked by relevance: `name`, `kind`, `file`, `line`, `signature`, `doc`, `importers` and `score`. Exports of installed dependencies have a `file` of the form `npm:<package>` and a `null` line.

`check_npm_package` takes `name` and returns JSON `{ name, installed, replacements }`. `installed` is true when any `package.json` tracked by git declares the package in `dependencies` or `devDependencies`. `replacements` lists the e18e replacements (native, micro-utility, preferred) for the package, and is empty when there are none.
