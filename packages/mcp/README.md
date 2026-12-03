# MCP server

`lesscode-mcp` is a stdio MCP server. Coding agents call it before writing new code or adding a dependency. It runs under Node 24 or later with no build step.

The package installs a `lesscode-mcp` bin, which is `src/main.ts`. Register it with Claude Code from the repository you want searched (the optional argument is the repository root and defaults to the current directory):

```sh
claude mcp add lesscode -- node /path/to/lesscode/packages/mcp/src/main.ts
```

Any MCP client that takes a command and arguments works the same way. A JSON config entry:

```json
{
  "mcpServers": {
    "lesscode": { "command": "lesscode-mcp", "args": ["/path/to/repository"] }
  }
}
```

This assumes `lesscode-mcp` is on the `PATH` (for example through `pnpm link`); otherwise use `"command": "node"` with the path to `main.ts` as the first argument.

## Requirements and cache

- The repository root must be a git repository. The server lists files with `git ls-files`, so a directory that is not a git repository makes every call return an error ("not a git repository").
- The index cache is `<git dir>/lesscode/symbols-v1.json` (`.git/lesscode/symbols-v1.json` in an ordinary checkout). It is inside the git directory, so it is never committed; delete it to force a rebuild. A cache written by another version of the extractor, or one that is corrupt, is rebuilt and never trusted.
- The first call builds the index cold: 5.2 s on Odudu (about 6,000 TypeScript files; measured, see [docs/design.md](../../docs/design.md)). Later calls update it incrementally. Calls that arrive while an update runs share it, so such a call sees the index as of that update's file scan; an edit saved after the scan began shows on the next call.

## Tools

`find_existing_code` takes `query`: a few short keywords or identifier-like terms, the names of what you would write (for example `polygon area` or `formatNumberCompact`), not a sentence describing the task. Search ranks by the words of names, signatures, doc comments and paths, and in the recall probes a full task prompt found 1 of 29 expected helpers in the top 10, its keywords 2 of 29 (see [bench/README.md](../../bench/README.md#search-recall)). It also takes an optional `kind` (a symbol kind such as `function`, `class` or `type`) and an optional `limit`. It updates the symbol index incrementally, then returns a JSON array of hits ranked by relevance: `name`, `localName` (only when the file declares the symbol under another name, as `export default class Panel` does: `name` is `default`, `localName` is `Panel`), `kind`, `file`, `line`, `signature`, `doc`, `importers` (the other files that use it; the file that defines it is not counted) and `score`. Exports of installed dependencies have a `file` of the form `npm:<package>` and a `null` line.

`check_npm_package` takes `name` and returns JSON `{ name, installed, replacements }`. `installed` is true when any `package.json` that git lists (tracked, or untracked and not ignored) declares the package in `dependencies` or `devDependencies`. `replacements` lists the e18e replacements (native, micro-utility, preferred) for the package, and is empty when there are none.
