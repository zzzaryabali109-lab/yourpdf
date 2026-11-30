import { EbookElement, EbookPage, makePage, newId } from "./model";

type ZipEntry = { name: string; method: number; compressedSize: number; localOffset: number };
type WordImage = { src: string; name: string };
const wordAttribute = (element: Element | undefined, name: string) => element?.getAttribute(`w:${name}`) ?? element?.getAttribute(name) ?? null;

function collectWordText(element: Element): string {
  let value = "";
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) continue;
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const child = node as Element;
    if (child.localName === "t") value += child.textContent ?? "";
    else if (child.localName === "tab") value += "\t";
    else if (child.localName === "br") value += wordAttribute(child, "type") === "page" ? "\n" : " ";
    else if (child.localName === "tc") value += `${collectWordText(child)}\t`;
    else if (child.localName === "tr") value += `${collectWordText(child).replace(/\t$/, "")}\n`;
    else value += collectWordText(child);
  }
  return value;
}

async function inflateRaw(bytes: Uint8Array) {
  const owned = new Uint8Array(bytes);
  const input = new Blob([owned.buffer as ArrayBuffer]).stream();
  const stream = input.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZipEntry(source: Uint8Array, entry: ZipEntry) {
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  if (view.getUint32(entry.localOffset, true) !== 0x04034b50) throw new Error("The Word document archive is invalid.");
  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const dataStart = entry.localOffset + 30 + nameLength + extraLength;
  const compressed = source.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(compressed);
  if (entry.method === 8) return inflateRaw(compressed);
  throw new Error("This Word document uses an unsupported compression method.");
}

async function readWordDocumentXml(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("This file is not a readable DOCX document.");
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  for (let index = 0; index < count && cursor + 46 <= bytes.length; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    entries.push({
      name: decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)),
      method: view.getUint16(cursor + 10, true), compressedSize: view.getUint32(cursor + 20, true),
      localOffset: view.getUint32(cursor + 42, true),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  const documentEntry = entries.find((entry) => entry.name === "word/document.xml");
  if (!documentEntry) throw new Error("The Word document does not contain editable document content.");
  const documentXml = new TextDecoder("utf-8").decode(await readZipEntry(bytes, documentEntry));
  const relationships = entries.find((entry) => entry.name === "word/_rels/document.xml.rels");
  const relationTargets = new Map<string, string>();
  if (relationships) {
    const relationXml = new DOMParser().parseFromString(new TextDecoder("utf-8").decode(await readZipEntry(bytes, relationships)), "application/xml");
    for (const relation of Array.from(relationXml.getElementsByTagNameNS("*", "Relationship"))) {
      const id = relation.getAttribute("Id"); const target = relation.getAttribute("Target");
      if (id && target && !relation.getAttribute("TargetMode")) {
        const normalized = target.startsWith("/") ? target.slice(1) : `word/${target}`.split("/").reduce<string[]>((parts, part) => { if (part === "..") parts.pop(); else if (part !== ".") parts.push(part); return parts; }, []).join("/");
        relationTargets.set(id, normalized);
      }
    }
  }
  const images: WordImage[] = [];
  for (const relationPath of new Set(relationTargets.values())) {
    const imageEntry = entries.find((entry) => entry.name === relationPath);
    if (!imageEntry || !/^word\/media\//.test(imageEntry.name)) continue;
    const imageBytes = await readZipEntry(bytes, imageEntry);
    let binary = "";
    for (let offset = 0; offset < imageBytes.length; offset += 0x8000) binary += String.fromCharCode(...imageBytes.subarray(offset, Math.min(imageBytes.length, offset + 0x8000)));
    const extension = imageEntry.name.split(".").pop()?.toLowerCase() ?? "png";
    const media = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension === "gif" ? "image/gif" : extension === "webp" ? "image/webp" : "image/png";
    images.push({ src: `data:${media};base64,${btoa(binary)}`, name: imageEntry.name.split("/").pop() ?? "Imported image" });
  }
  let pageWidth = 595.28; let pageHeight = 841.89;
  const section = /<w:pgSz\b([^>]*)\/?\s*>/.exec(documentXml)?.[1] ?? "";
  const width = Number(/\bw:w="(\d+)"/.exec(section)?.[1] ?? 0);
  const height = Number(/\bw:h="(\d+)"/.exec(section)?.[1] ?? 0);
  if (width > 0 && height > 0) {
    pageWidth = width / 20; pageHeight = height / 20;
  }
  return { xml: documentXml, pageWidth, pageHeight, relationTargets, images };
}

function paragraphElement(paragraph: Element, text: string, x: number, y: number, width: number, height: number): EbookElement {
  const styleNode = paragraph.getElementsByTagNameNS("*", "pStyle")[0];
  const paragraphStyle = wordAttribute(styleNode, "val")?.toLowerCase() ?? "";
  const isTitle = /title|heading1/.test(paragraphStyle);
  const isHeading = /heading|subtitle/.test(paragraphStyle);
  const firstRun = paragraph.getElementsByTagNameNS("*", "rPr")[0];
  const sizeNode = firstRun?.getElementsByTagNameNS("*", "sz")[0];
  const bold = firstRun?.getElementsByTagNameNS("*", "b").length ? true : isTitle || isHeading;
  const italic = firstRun?.getElementsByTagNameNS("*", "i").length ? true : false;
  const fontSize = sizeNode ? Number(wordAttribute(sizeNode, "val")) / 2 : isTitle ? 26 : isHeading ? 18 : 12;
  const color = wordAttribute(firstRun?.getElementsByTagNameNS("*", "color")[0], "val");
  const justify = wordAttribute(paragraph.getElementsByTagNameNS("*", "jc")[0], "val");
  return {
    id: newId(), type: "text", x, y, w: width, h: Math.max(height, isTitle ? 5 : 3.2), text,
    fontFamily: isTitle || isHeading ? "Georgia" : "Arial", fontSize: Math.max(7, Math.min(64, fontSize || 12)),
    color: color && /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : "#292929", bold, italic,
    align: justify === "center" ? "center" : justify === "right" ? "right" : "left",
  };
}

export async function importWordAsEditablePages(file: File): Promise<EbookPage[]> {
  if (!("DecompressionStream" in globalThis)) throw new Error("This browser cannot read DOCX archives. Use the preserve-layout import mode instead.");
  const { xml, pageWidth, pageHeight, relationTargets, images } = await readWordDocumentXml(file);
  const imageByPath = new Map<string, WordImage>();
  images.forEach((image) => imageByPath.set(`word/media/${image.name}`, image));
  const parser = new DOMParser();
  const document = parser.parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("The Word document content is malformed.");
  const paragraphs = Array.from(document.getElementsByTagNameNS("*", "p"));
  const pages: EbookPage[] = [];
  let current = makePage(pageWidth, pageHeight);
  current.title = "Imported page 1";
  pages.push(current);
  let y = 8;
  for (const paragraph of paragraphs) {
    const value = collectWordText(paragraph).trim();
    const style = wordAttribute(paragraph.getElementsByTagNameNS("*", "pStyle")[0], "val")?.toLowerCase() ?? "";
    const fontSize = /title|heading1/.test(style) ? 25 : /heading|subtitle/.test(style) ? 17 : 12;
    const estimatedLines = Math.max(1, Math.ceil(value.length / Math.max(28, pageWidth / (fontSize * .53))));
    const height = estimatedLines * fontSize * 1.4 / pageHeight * 100;
    const forcedBreak = paragraph.getElementsByTagNameNS("*", "br").length > 0 && Array.from(paragraph.getElementsByTagNameNS("*", "br")).some((node) => wordAttribute(node, "type") === "page");
    if ((y + height > 88 || forcedBreak) && current.elements.length) {
      if (pages.length >= 40) break;
      current = makePage(pageWidth, pageHeight); current.title = `Imported page ${pages.length + 1}`; pages.push(current); y = 8;
    }
    if (value) {
      current.elements.push(paragraphElement(paragraph, value, 8, y, 84, Math.max(3, height)));
      y += height + (fontSize > 15 ? 1.2 : .65);
    }
    const usedRelations = Array.from(paragraph.getElementsByTagNameNS("*", "blip")).map((image) => image.getAttribute("r:embed") ?? image.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed")).filter((value): value is string => !!value);
    for (const relationId of usedRelations) {
      const target = relationTargets.get(relationId); const image = target ? imageByPath.get(target) : undefined;
      if (!image || y > 78) continue;
      const aspectHint = image.src.includes("image/jpeg") ? 16 : 14;
      current.elements.push({ id: newId(), type: "image", x: 12, y, w: 76, h: aspectHint, src: image.src, fit: "contain" });
      y += aspectHint + 1;
    }
  }
  return pages.filter((page) => page.elements.length > 0);
}
