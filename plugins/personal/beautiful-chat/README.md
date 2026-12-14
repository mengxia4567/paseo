# Beautiful Chat for Paseo 0.21.3

Based on [Beautiful Chat 4e42ef8](https://github.com/ABorakati/beautiful-chat/tree/4e42ef89102cf3a1eed575d780ed40599493e9e9) by ABorakati. The original MIT license is included.

Beautiful Chat ships as an optional built-in on the personal branch. In Settings → Host → Plugins → Installed, turn it on and approve client execution. Open the plugin page to change the host's chat presentation settings. For local development, enable it on a disposable daemon built from this checkout.

It styles text prompts, completed Markdown replies, reasoning, tool calls, checklists, notices, errors and context compaction. Streaming replies, prompts with attachments or sender attribution, agent-to-agent messages, approval UI, Mermaid and generative UI retain their existing renderers. Paseo owns turn folding and native usage; the plugin does not install a document-wide find bar or infer tokens per prompt. Tool grouping in the native detailed view is distinct from the plugin’s expandable tool cards.

Failed tool calls show their status and any exit code in the header. Select the header to read the output. When a running call fails, the card folds automatically unless you have already opened or closed it manually. Agent questions stay open by default.

The daemon stores presentation settings and tokenises syntax for code blocks. The plugin registers no file, image or shell RPC: a local path stays text, and a picture is drawn only when the timeline supplied inline `data:`/`blob:` bytes. Remote images are handed to the host's external opener on a press instead of being fetched by the renderer.

Run the original plugin unit tests with `npm ci` followed by `npm test` in this directory. The manifest build uses `npm ci --omit=dev --ignore-scripts`, so only the production parser dependencies are installed from the committed lock. The matching host has regressions in `packages/app/src/plugins/timeline/projection.test.ts` and `packages/app/src/agent-stream/turn-collapse/model.test.ts`.
