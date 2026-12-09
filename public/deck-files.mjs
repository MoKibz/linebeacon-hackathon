const IMAGE_FILE = /\.(?:jpe?g|png|webp)$/i;
export const MAX_UPLOAD = 40 * 1024 * 1024;
const RENDER_SIZE = 1400;

export async function loadDeck(files) {
  if (!files.length) throw new Error("Choose a presentation or image.");
  if (files.reduce((size, file) => size + file.size, 0) > MAX_UPLOAD) {
    throw new Error("Choose files totaling 40 MB or less.");
  }

  const [file] = files;
  if (files.every((item) => IMAGE_FILE.test(item.name))) {
    return {
      title: files.length === 1 ? file.name.replace(/\.[^.]+$/, "") : "Uploaded slides",
      count: files.length,
      async render(index, canvas) {
        const content = await createImageBitmap(files[index]);
        try {
          const scale = Math.min(1, RENDER_SIZE / Math.max(content.width, content.height));
          canvas.width = Math.max(1, Math.round(content.width * scale));
          canvas.height = Math.max(1, Math.round(content.height * scale));
          const context = canvas.getContext("2d");
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(content, 0, 0, canvas.width, canvas.height);
        } finally {
          content.close();
        }
      }
    };
  }

  if (files.length !== 1) throw new Error("Choose one presentation or a group of images.");
  const title = file.name.replace(/\.[^.]+$/, "");
  if (/\.pdf$/i.test(file.name)) {
    const pdfjs = await import("/vendor/pdf/build/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf/build/pdf.worker.min.mjs";
    const loading = pdfjs.getDocument({
      data: await file.arrayBuffer(),
      cMapUrl: "/vendor/pdf/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/vendor/pdf/standard_fonts/",
      wasmUrl: "/vendor/pdf/wasm/",
      iccUrl: "/vendor/pdf/iccs/"
    });
    try {
      const document = await loading.promise;
      return {
        title,
        count: document.numPages,
        async readText(index) {
          const page = await document.getPage(index + 1);
          const { items } = await page.getTextContent();
          return items.map((item) => item.str === undefined ? "" : item.str + (item.hasEOL ? "\n" : " ")).join("");
        },
        async selectableText(index, width, height) {
          const page = await document.getPage(index + 1);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: RENDER_SIZE / Math.max(base.width, base.height) });
          const { rawDims, scale, rotation, userUnit } = viewport;
          const content = await page.getTextContent();
          return { content, width, height, totalScale: scale * userUnit, viewport: { rawDims, scale, rotation } };
        },
        async render(index, canvas) {
          const page = await document.getPage(index + 1);
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: RENDER_SIZE / Math.max(size.width, size.height) });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          // Rendering a still image should finish even while the lecturer tab is in the background.
          await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, intent: "print" }).promise;
          page.cleanup();
        },
        dispose: () => loading.destroy()
      };
    } catch (error) {
      await loading.destroy();
      throw error;
    }
  }
  if (/\.pptx$/i.test(file.name)) {
    const { PptxRenderer } = await import("/vendor/pptx/index.js");
    const renderer = new PptxRenderer();
    try {
      await renderer.load(file);
      if (!renderer.slideCount) throw new Error("This PowerPoint has no slides.");
      return {
        title,
        count: renderer.slideCount,
        render: (index, canvas) => renderer.renderSlide(index, canvas, 1280),
        dispose: () => renderer.destroy()
      };
    } catch (error) {
      renderer.destroy();
      throw error;
    }
  }
  throw new Error("Choose a PDF, PPTX, PNG, JPEG, or WebP file.");
}
