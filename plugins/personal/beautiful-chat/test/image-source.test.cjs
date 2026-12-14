const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve, dirname } = require("node:path");
const { runInThisContext } = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relPath, mocks = {}) {
  const cache = new Map();
  function load(target) {
    const filename = resolve(__dirname, "..", target);
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const source = ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const localRequire = (id) => {
      if (id in mocks) return mocks[id];
      if (id.startsWith(".")) {
        const base = resolve(dirname(filename), id);
        for (const ext of [".ts", ".tsx"]) {
          try {
            readFileSync(base + ext, "utf8");
            return load(base + ext);
          } catch {
            // Try next extension.
          }
        }
        return new Proxy({}, { get: (_, key) => key });
      }
      return createRequire(filename)(id);
    };
    runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
      localRequire,
      mod,
      mod.exports,
    );
    return mod.exports;
  }
  return load(relPath);
}

const { resolveImageSource } = loadTs("client/components/markdown/markdown-image.tsx", {
  react: { default: {} },
  "react/jsx-runtime": {
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
  },
  "../image-preview": { ImagePreview: "ImagePreview" },
  "../open-link": { openLink: () => {} },
});

test("resolveImageSource: only data:/blob: payloads count as inline bytes", () => {
  assert.deepEqual(resolveImageSource("data:image/png;base64,AAAA"), {
    kind: "inline",
    uri: "data:image/png;base64,AAAA",
  });
  assert.deepEqual(resolveImageSource("blob:https://host/1234"), {
    kind: "inline",
    uri: "blob:https://host/1234",
  });
});

test("resolveImageSource: a remote URL is never fetched by the renderer", () => {
  assert.deepEqual(resolveImageSource("https://example.com/a.png"), {
    kind: "remote",
    uri: "https://example.com/a.png",
  });
});

test("resolveImageSource: local file targets stay paths, not readable bytes", () => {
  assert.deepEqual(resolveImageSource("file:///tmp/my%20image.png"), {
    kind: "file",
    path: "/tmp/my image.png",
  });
  assert.deepEqual(resolveImageSource("file:///C:/Users/a/doc.md"), {
    kind: "file",
    path: "C:/Users/a/doc.md",
  });
  assert.deepEqual(resolveImageSource("/tmp/screenshot.png"), {
    kind: "file",
    path: "/tmp/screenshot.png",
  });
});

test("resolveImageSource: unsafe or non-image targets have no source", () => {
  assert.deepEqual(resolveImageSource("javascript:alert(1)"), { kind: "none" });
  assert.deepEqual(resolveImageSource(""), { kind: "none" });
  assert.deepEqual(resolveImageSource("notes.md"), { kind: "none" });
});
