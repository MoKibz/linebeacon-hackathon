const fs = require("node:fs");
const path = require("node:path");
const { prepareWhisper } = require("./build-whisper");

const root = __dirname;
const output = path.join(root, "dist");

function copy(source, destination) {
  const target = path.join(output, destination);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.join(root, source), target, { recursive: true });
}

for (const file of fs.readdirSync(path.join(root, "public"), { withFileTypes: true })) {
  if (file.isFile() && /\.(?:html|css|m?js)$/.test(file.name)) copy("public/" + file.name, file.name);
}

for (const entry of ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "cmaps", "standard_fonts", "wasm", "iccs"]) {
  copy("node_modules/pdfjs-dist/" + entry, "vendor/pdf/" + entry);
}
copy("node_modules/pdfjs-dist/LICENSE", "vendor/pdf/LICENSE");
copy("node_modules/pptx-browser/src", "vendor/pptx");
copy("node_modules/pptx-browser/LICENSE", "vendor/pptx/LICENSE");

prepareWhisper(output).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
