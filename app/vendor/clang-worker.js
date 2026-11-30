(() => {
  // editor/clang-core.js
  function createClangCore(API2, assets, progress = () => {
  }) {
    const modules = /* @__PURE__ */ new Map(), buffers = /* @__PURE__ */ new Map();
    function buffer(name) {
      if (!buffers.has(name)) buffers.set(name, Promise.resolve(assets.read(name)));
      return buffers.get(name);
    }
    function module(name) {
      if (!modules.has(name)) modules.set(name, buffer(name).then((bytes) => WebAssembly.compile(bytes)));
      return modules.get(name);
    }
    async function execute({ kind = "run", language = "cpp", source = "", stdin = "", feature, line = 1, column = 0 }) {
      if (!["c", "cpp"].includes(language)) throw new Error("\u4E0D\u652F\u6301\u7684 C/C++ \u8BED\u8A00\u3002");
      if (source.length > 2e5 || stdin.length > 64e3) throw new Error("\u4EE3\u7801\u6216\u8F93\u5165\u8D85\u8FC7\u957F\u5EA6\u9650\u5236\u3002");
      let text = "", phase = "load";
      const decoder = new TextDecoder();
      const capture = (raw) => {
        const value = decoder.decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)), { stream: true });
        if (text.length < 64e3) text += value.slice(0, 64e3 - text.length);
      };
      progress("load");
      const api = new API2({
        readBuffer: buffer,
        compileStreaming: module,
        hostWrite: capture,
        clang: "clang.wasm",
        lld: "lld.wasm",
        memfs: "memfs.wasm",
        sysroot: "sysroot.tar"
      });
      api.hostLog = () => {
      };
      api.hostLogAsync = (_message, promise) => promise;
      try {
        await Promise.all([api.ready, module("clang.wasm"), ...kind === "run" ? [module("lld.wasm")] : []]);
        const file = language === "c" ? "main.c" : "main.cpp";
        api.memfs.addFile(file, new TextEncoder().encode(source));
        const flags = [
          "-cc1",
          "-triple",
          "wasm32-unknown-wasi",
          "-isysroot",
          "/",
          ...language === "cpp" ? ["-internal-isystem", "/include/c++/v1"] : [],
          "-internal-isystem",
          "/lib/clang/8.0.1/include",
          "-internal-isystem",
          "/include",
          "-std=" + (language === "c" ? "c17" : "c++17"),
          "-ferror-limit",
          "20",
          "-fmessage-length",
          "0",
          "-Wall",
          "-Wextra",
          "-x",
          language === "c" ? "c" : "c++"
        ];
        phase = "compile";
        progress(phase);
        if (kind === "analysis") {
          if (feature === "complete") {
            const row = source.split("\n")[Math.max(0, line - 1)] || "";
            const byteColumn = new TextEncoder().encode([...row].slice(0, column).join("")).length + 1;
            flags.push("-code-completion-at=" + file + ":" + line + ":" + byteColumn);
          }
          try {
            await api.run(await module("clang.wasm"), "clang", ...flags, "-fsyntax-only", file);
          } catch (error) {
            if (typeof error.code !== "number") throw error;
          }
          if (feature === "complete") return { items: text.split("\n").filter((s) => s.startsWith("COMPLETION: ")).slice(0, 400).map((s) => {
            const content = s.slice(12), pos = content.indexOf(" : ");
            return { label: pos < 0 ? content : content.slice(0, pos), type: "variable", detail: pos < 0 ? "Clang" : content.slice(pos + 3), insertText: pos < 0 ? content : content.slice(0, pos) };
          }).filter((i) => i.label !== "Pattern") };
          return { diagnostics: parseDiagnostics(text, source) };
        }
        await api.run(await module("clang.wasm"), "clang", ...flags, "-O0", "-emit-obj", "-o", "main.o", file);
        phase = "link";
        progress(phase);
        await api.run(
          await module("lld.wasm"),
          "wasm-ld",
          "--no-threads",
          "-z",
          "stack-size=1048576",
          "--max-memory=67108864",
          "-Llib/wasm32-wasi",
          "lib/wasm32-wasi/crt1.o",
          "main.o",
          ...language === "cpp" ? ["-lc++", "-lc++abi"] : [],
          "-lc",
          "lib/clang/8.0.1/lib/wasi/libclang_rt.builtins-wasm32.a",
          "-o",
          "main.wasm"
        );
        const wasm = await WebAssembly.compile(api.memfs.getFileContents("main.wasm"));
        if (WebAssembly.Module.imports(wasm).some((i) => i.module !== "wasi_unstable")) throw new Error("\u7A0B\u5E8F\u8BF7\u6C42\u4E86\u672A\u63D0\u4F9B\u7684\u6D4F\u89C8\u5668\u6216\u7CFB\u7EDF\u63A5\u53E3\u3002");
        if (text.trim()) text += "\n";
        else text = "";
        const inputBytes = new TextEncoder().encode(stdin);
        api.memfs.setStdinStr(Array.from(inputBytes, (b) => String.fromCharCode(b)).join(""));
        phase = "run";
        progress(phase);
        await api.run(wasm, "main.wasm");
        text += decoder.decode();
        return { status: "finished", outputs: text ? [{ type: "stream", text: text.slice(0, 64e3) }] : [], detail: "", variables: [] };
      } catch (error) {
        text += decoder.decode();
        if (kind === "analysis" && phase === "compile") return { diagnostics: parseDiagnostics(text, source) };
        const detail = { load: "\u5DE5\u5177\u94FE\u52A0\u8F7D\u5931\u8D25", compile: "\u7F16\u8BD1\u5931\u8D25", link: "\u94FE\u63A5\u5931\u8D25", run: "\u7A0B\u5E8F\u8FD0\u884C\u5931\u8D25" }[phase] + ": " + (typeof error.code === "number" ? "\u9000\u51FA\u7801 " + error.code : String(error.message || error)).slice(0, 3e3);
        return { status: "error", outputs: [...text ? [{ type: "stream", text: text.slice(0, 64e3) }] : [], { type: "error", text: detail }], detail, variables: [] };
      }
    }
    return { execute };
  }
  function parseDiagnostics(text, source) {
    const lines = source.split("\n");
    return [...text.matchAll(/main\.(?:c|cpp):(\d+):(\d+): (fatal error|error|warning|note): ([^\n]*)/g)].slice(0, 100).map((m) => {
      const line = Number(m[1]), row = lines[line - 1] || "", byteColumn = Number(m[2]) - 1;
      let bytes = 0, column = 0;
      for (const ch of row) {
        if (bytes >= byteColumn) break;
        bytes += new TextEncoder().encode(ch).length;
        column++;
      }
      return { line, column, end_line: line, end_column: Math.min([...row].length, column + 1), severity: m[3].includes("error") ? "error" : m[3] === "warning" ? "warning" : "info", message: m[4] };
    });
  }

  // editor/clang-worker.js
  var core = null;
  var base = "";
  var chain = Promise.resolve();
  var activeId = null;
  self.onmessage = (event) => {
    const request = event.data;
    chain = chain.then(async () => {
      if (request.init) {
        base = request.base;
        importScripts(base + "shared.js");
        core = createClangCore(API, { read: async (name) => {
          const response = await fetch(base + name, { credentials: "omit" });
          if (!response.ok) throw new Error("\u65E0\u6CD5\u8BFB\u53D6 " + name);
          return response.arrayBuffer();
        } }, (phase) => self.postMessage({ id: activeId, phase }));
        self.postMessage({ initialized: true });
        return;
      }
      activeId = request.id;
      try {
        self.postMessage({ id: request.id, result: await core.execute(request) });
      } catch (error) {
        self.postMessage({ id: request.id, error: String(error.message || error) });
      }
    }).catch((error) => self.postMessage({ bootError: String(error.message || error) }));
  };
})();
