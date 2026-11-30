import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { createZipFromBlobs } from "@/lib/simple-zip";
import type { EbookProject } from "./model";

function parseColor(value = "#000000") {
  const match = /^#?([0-9a-f]{6})$/i.exec(value);
  if (!match) return rgb(0, 0, 0);
  const hex = match[1];
  return rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
}

function dataUriBytes(value: string) {
  const comma = value.indexOf(",");
  if (comma < 0) throw new Error("The image data could not be read.");
  const binary = atob(value.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function embedImage(document: PDFDocument, source: string) {
  const bytes = dataUriBytes(source);
  const mimeType = /^data:([^;,]+)/i.exec(source)?.[1]?.toLowerCase() ?? "image/png";
  if (mimeType === "image/png") return document.embedPng(bytes);
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") return document.embedJpg(bytes);
  if (typeof createImageBitmap !== "function" || typeof window === "undefined") throw new Error("This browser cannot prepare one of the uploaded image formats for PDF export.");
  const bitmap = await createImageBitmap(new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }));
  const canvas = window.document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Could not prepare an image for PDF export.");
  context.drawImage(bitmap, 0, 0); bitmap.close();
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not encode an image for PDF export.")), "image/png"));
  return document.embedPng(new Uint8Array(await png.arrayBuffer()));
}

function wrapText(text: string, font: Awaited<ReturnType<PDFDocument["embedFont"]>>, fontSize: number, maxWidth: number) {
  const output: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!paragraph) { output.push(""); continue; }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, fontSize) > maxWidth) { output.push(line); line = word; }
      else line = next;
    }
    if (line) output.push(line);
  }
  return output;
}

export async function exportProjectPdf(project: EbookProject, print = false) {
  const document = await PDFDocument.create();
  document.setTitle(project.title);
  document.setCreator("YourPDF Ebook Creator");
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const italic = await document.embedFont(StandardFonts.HelveticaOblique);
  for (const source of project.pages) {
    const page = document.addPage([source.width, source.height]);
    page.drawRectangle({ x: 0, y: 0, width: source.width, height: source.height, color: parseColor(source.background) });
    if (source.backgroundImage) {
      const image = await embedImage(document, source.backgroundImage);
      page.drawImage(image, { x: 0, y: 0, width: source.width, height: source.height });
    }
    for (const element of source.elements) {
      const x = Math.max(0, (element.x / 100) * source.width);
      const yTop = (element.y / 100) * source.height;
      const width = Math.max(1, (element.w / 100) * source.width);
      const height = Math.max(1, (element.h / 100) * source.height);
      const y = source.height - yTop - height;
      if (element.type === "image" && element.src) {
        const image = await embedImage(document, element.src);
        const scale = Math.min(width / image.width, height / image.height);
        const drawWidth = image.width * scale;
        const drawHeight = image.height * scale;
        page.drawImage(image, { x: x + (width - drawWidth) / 2, y: y + (height - drawHeight) / 2, width: drawWidth, height: drawHeight, opacity: element.opacity ?? 1, rotate: degrees(element.rotate ?? 0) });
        continue;
      }
      if (element.type === "shape") {
        const color = parseColor(element.background ?? element.color);
        if (element.shape === "circle") page.drawEllipse({ x: x + width / 2, y: y + height / 2, xScale: width / 2, yScale: height / 2, color, opacity: element.opacity ?? 1 });
        else page.drawRectangle({ x, y, width, height, color, opacity: element.opacity ?? 1 });
        continue;
      }
      if (element.type === "line") {
        page.drawLine({ start: { x, y: source.height - yTop }, end: { x: x + width, y: source.height - yTop }, color: parseColor(element.background ?? element.color), thickness: Math.max(1, height), opacity: element.opacity ?? 1 });
        continue;
      }
      if (element.type === "text" || element.type === "pageNumber") {
        if (element.background && element.background !== "transparent") page.drawRectangle({ x, y, width, height, color: parseColor(element.background), opacity: element.opacity ?? 1, rotate: degrees(element.rotate ?? 0) });
        const content = element.type === "pageNumber" ? String(project.pages.indexOf(source) + 1) : element.text ?? "";
        const font = element.italic ? italic : element.bold ? bold : regular;
        const fontSize = Math.max(4, element.fontSize ?? 14);
        const lines = wrapText(content, font, fontSize, Math.max(8, width));
        const lineHeight = fontSize * 1.35;
        lines.forEach((line, index) => {
          if (!line) return;
          const textWidth = font.widthOfTextAtSize(line, fontSize);
          let textX = x;
          if (element.align === "center") textX += Math.max(0, (width - textWidth) / 2);
          else if (element.align === "right") textX += Math.max(0, width - textWidth);
          const textY = source.height - yTop - fontSize - index * lineHeight;
          page.drawText(line, { x: textX, y: textY, size: fontSize, font, color: parseColor(element.color), opacity: element.opacity ?? 1, maxWidth: width, rotate: degrees(element.rotate ?? 0) });
          if (element.underline) page.drawLine({ start: { x: textX, y: textY - 1.5 }, end: { x: textX + textWidth, y: textY - 1.5 }, color: parseColor(element.color), thickness: Math.max(.5, fontSize / 18) });
        });
      }
    }
  }
  const pdfBytes = await document.save({ useObjectStreams: !print });
  return new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
}

const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
const blobText = (value: string, type = "application/xml") => new Blob([value], { type });

export async function exportProjectEpub(project: EbookProject) {
  const entries = [
    { name: "mimetype", blob: blobText("application/epub+zip", "text/plain") },
    { name: "META-INF/container.xml", blob: blobText('<?xml version="1.0" encoding="UTF-8"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>') },
  ];
  const pageFiles: string[] = [];
  const manifestItems: string[] = [];
  const spineItems: string[] = [];
  const imageFiles = new Map<string, { name: string; data: string; mediaType: string }>();
  const registerImage = (source: string) => {
    let image = imageFiles.get(source);
    if (image) return image;
    const comma = source.indexOf(",");
    if (comma < 0) throw new Error("An ebook image could not be read for EPUB export.");
    const mediaType = /^data:([^;,]+)/i.exec(source)?.[1]?.toLowerCase() ?? "image/png";
    const extension = mediaType === "image/png" ? "png" : mediaType === "image/gif" ? "gif" : mediaType === "image/webp" ? "webp" : mediaType === "image/svg+xml" ? "svg" : mediaType === "image/jpeg" ? "jpg" : "bin";
    if (extension === "bin") throw new Error(`EPUB export does not support ${mediaType} images yet.`);
    image = { name: `images/image-${imageFiles.size + 1}.${extension}`, data: source.slice(comma + 1), mediaType };
    imageFiles.set(source, image);
    return image;
  };
  project.pages.forEach((page, index) => {
    const pageName = `page-${index + 1}.xhtml`;
    pageFiles.push(pageName); manifestItems.push(`<item id="p${index + 1}" href="${pageName}" media-type="application/xhtml+xml"/>`); spineItems.push(`<itemref idref="p${index + 1}"/>`);
    const background = page.backgroundImage ? `background-image:url('${registerImage(page.backgroundImage).name}')` : "";
    const blocks = page.elements.map((element) => {
      const position = `position:absolute;left:${element.x}%;top:${element.y}%;width:${element.w}%;height:${element.h}%;transform:rotate(${element.rotate ?? 0}deg);opacity:${element.opacity ?? 1}`;
      if (element.type === "image" && element.src) {
        const image = registerImage(element.src);
        return `<img src="${image.name}" alt="" style="${position};object-fit:${element.fit ?? "contain"};border-radius:${element.radius ?? 0}px"/>`;
      }
      if (element.type === "shape") return `<div style="${position};background:${element.background ?? element.color ?? "#ccc"};border-radius:${element.shape === "circle" ? "50%" : `${element.radius ?? 0}px`}"></div>`;
      if (element.type === "line") return `<div style="${position};background:${element.background ?? element.color ?? "#ddd"}"></div>`;
      if (element.type === "text" || element.type === "pageNumber") {
        const textStyles = `font-family:${element.fontFamily ?? "Arial"},sans-serif;font-size:${Math.round((element.fontSize ?? 14) * 4 / 3)}px;color:${element.color ?? "#222222"};font-weight:${element.bold ? "700" : "400"};font-style:${element.italic ? "italic" : "normal"};text-align:${element.align ?? "left"};text-decoration:${element.underline ? "underline" : "none"};background:${element.background && element.background !== "transparent" ? element.background : "transparent"};white-space:pre-wrap;overflow-wrap:anywhere`;
        const content = element.type === "pageNumber" ? String(index + 1) : element.text ?? "";
        return `<div style="${position};${textStyles}">${xml(content).replaceAll("\n", "<br/>\n")}</div>`;
      }
      return "";
    }).join("\n");
    const pageHtml = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${xml(page.title || `Page ${index + 1}`)}</title><meta charset="utf-8"/><meta name="viewport" content="width=device-width,height=device-height"/><style>html,body{margin:0;padding:0}.ebook-page{position:relative;overflow:hidden;width:100%;aspect-ratio:${page.width}/${page.height};background:${page.background};${background};background-size:100% 100%;background-position:center;page-break-after:always}</style></head><body><section class="ebook-page" aria-label="${xml(page.title || `Page ${index + 1}`)}">${blocks}</section></body></html>`;
    entries.push({ name: `OEBPS/${pageName}`, blob: blobText(pageHtml, "application/xhtml+xml") });
  });
  for (const image of imageFiles.values()) {
    const raw = atob(image.data); const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    entries.push({ name: `OEBPS/${image.name}`, blob: new Blob([bytes], { type: image.mediaType }) });
    manifestItems.push(`<item id="img${manifestItems.length}" href="${image.name}" media-type="${image.mediaType}"/>`);
  }
  const nav = `<nav xmlns="http://www.w3.org/1999/xhtml" epub:type="toc"><h1>Contents</h1><ol>${pageFiles.map((name, index) => `<li><a href="${name}">${xml(project.pages[index].title || `Page ${index + 1}`)}</a></li>`).join("")}</ol></nav>`;
  entries.push({ name: "OEBPS/nav.xhtml", blob: blobText(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body>${nav}</body></html>`, "application/xhtml+xml") });
  entries.push({ name: "OEBPS/content.opf", blob: blobText(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">${xml(project.id)}</dc:identifier><dc:title>${xml(project.title)}</dc:title><dc:language>en</dc:language></metadata><manifest>${manifestItems.join("")}<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine>${spineItems.join("")}</spine></package>`) });
  const zip = await createZipFromBlobs(entries);
  return new Blob([zip], { type: "application/epub+zip" });
}

export async function exportProjectDocx(project: EbookProject) {
  const paragraphs = project.pages.flatMap((page, pageIndex) => [
    `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${xml(page.title || `Page ${pageIndex + 1}`)}</w:t></w:r></w:p>`,
    ...page.elements.filter((element) => element.type === "text").map((element) => {
      const paragraphsOfText = (element.text ?? "").split("\n").map((line) => `<w:r><w:rPr>${element.bold ? "<w:b/>" : ""}${element.italic ? "<w:i/>" : ""}<w:color w:val="${(element.color ?? "#222222").replace("#", "")}"/><w:sz w:val="${Math.round((element.fontSize ?? 14) * 2)}"/></w:rPr><w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join("");
      const align = element.align === "center" ? "center" : element.align === "right" ? "right" : "left";
      return `<w:p><w:pPr><w:jc w:val="${align}"/></w:pPr>${paragraphsOfText}</w:p>`;
    }),
    `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`,
  ]);
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join("")}<w:sectPr><w:pgSz w:w="${Math.round(project.width * 20)}" w:h="${Math.round(project.height * 20)}"/></w:sectPr></w:body></w:document>`;
  const entries = [
    { name: "[Content_Types].xml", blob: blobText('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
    { name: "_rels/.rels", blob: blobText('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
    { name: "word/document.xml", blob: blobText(documentXml) },
  ];
  const zip = await createZipFromBlobs(entries);
  return new Blob([zip], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}
