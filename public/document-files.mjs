import { loadDeck, MAX_UPLOAD } from "./deck-files.mjs";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function block(text, level = 0) {
  return { text: text.trim(), level };
}

async function openXmlPackage(file) {
  const { readZip } = await import("/vendor/pptx/zip.js");
  const archive = await readZip(await file.arrayBuffer());
  return (path) => {
    if (!archive[path]) return null;
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(archive[path]), "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("The document contains invalid XML.");
    return xml;
  };
}

async function wordBlocks(file) {
  const readXml = await openXmlPackage(file);
  const xml = readXml("word/document.xml");
  if (!xml) throw new Error("This Word file has no readable document body.");
  const styles = readXml("word/styles.xml");
  const nodes = (element, localName) => Array.from(element?.getElementsByTagNameNS(WORD, localName) || []);
  const value = (element, localName) => nodes(element, localName)[0]?.getAttributeNS(WORD, "val");
  const headingLevel = (name) => Number(name?.match(/^heading\s*([1-6])$/i)?.[1]) || 0;
  const headingStyles = new Map(nodes(styles, "style").map((style) => {
    const level = value(style, "outlineLvl");
    const numeric = level === undefined ? -1 : Number(level);
    return [style.getAttributeNS(WORD, "styleId"), numeric >= 0 && numeric < 6 ? numeric + 1 : headingLevel(value(style, "name"))];
  }));
  return nodes(xml, "p").map((paragraph) => {
    const style = value(paragraph, "pStyle");
    const text = nodes(paragraph, "*")
      .filter((node) => ["t", "tab", "br", "cr"].includes(node.localName) && node.closest("p") === paragraph)
      .map((node) => node.localName === "t" ? node.textContent : node.localName === "tab" ? "\t" : "\n")
      .join("");
    return block(text, headingStyles.get(style) || headingLevel(style));
  });
}

async function openDocumentBlocks(file) {
  const readXml = await openXmlPackage(file);
  const xml = readXml("content.xml");
  if (!xml) throw new Error("This OpenDocument file has no readable content.");
  const namespace = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
  return Array.from(xml.getElementsByTagNameNS(namespace, "*"))
    .filter((element) => element.localName === "p" || element.localName === "h")
    .map((element) => block(element.textContent, element.localName === "h" ? Number(element.getAttributeNS(namespace, "outline-level")) || 1 : 0));
}

export async function loadDocument(file) {
  if (!file || file.size > MAX_UPLOAD) throw new Error("Choose one document of 40 MB or less.");
  const title = file.name.replace(/\.[^.]+$/, "");
  if (/\.pdf$/i.test(file.name)) {
    const pdf = await loadDeck([file]);
    return {
      title,
      count: pdf.count,
      async read(index) {
        const text = await pdf.readText(index);
        return text.split(/\r?\n/).map((line) => block(line)).filter((item) => item.text);
      },
      render: pdf.render,
      dispose: pdf.dispose
    };
  }
  let blocks;
  if (/\.docx$/i.test(file.name)) {
    blocks = await wordBlocks(file);
  } else if (/\.odt$/i.test(file.name)) {
    blocks = await openDocumentBlocks(file);
  } else if (/\.(?:txt|md|csv)$/i.test(file.name)) {
    const markdown = /\.md$/i.test(file.name);
    blocks = (await file.text()).split(/\r?\n/).map((line) => {
      const heading = markdown && line.match(/^(#{1,6})\s+(.+)/);
      return heading ? block(heading[2], heading[1].length) : block(line);
    });
  } else {
    throw new Error("Choose a PDF, DOCX, ODT, text, Markdown, or CSV document.");
  }
  blocks = blocks.filter((item) => item.text);
  return { title, count: 1, read: () => blocks };
}
