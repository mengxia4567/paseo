# Personal built-in plugins

Each directory contains one plugin package. Its `paseo-plugin.json` ID matches the directory name. Add that ID to `personalBuiltinPlugins` in `packages/server/src/server/plugins/builtin/index.ts` to ship it as an optional built-in. The host shows these plugins under Settings → Host → Plugins → Installed. Enable the plugin on the host and approve its client execution in each client that uses it.

Keep the upstream license, source URL and pinned revision in the package. Record the changes made for this fork in its README. Review changes to the plugin entry points, dependencies and install commands at each update. Keep runtime dependencies in the package lockfile. The server build copies the package into `dist/server/builtin-plugins/personal/` and installs its locked production dependencies with npm lifecycle scripts disabled. The daemon compiles the shipped package without an install step.

Run tests and type checks from the plugin directory. Run `npm run build:server` followed by `node --test scripts/builtin-plugins-dist.test.mjs` from the repository root to exercise the shipped directories. Check the built-in's enable, client approval, settings, reload and disable flows with a disposable daemon before pushing `custom`.

No personal built-in plugins are currently bundled. `personalBuiltinPlugins` in
`packages/server/src/server/plugins/builtin/index.ts` stays intentionally empty as the
extension point, and an empty list does not register or present any installed plugin.
