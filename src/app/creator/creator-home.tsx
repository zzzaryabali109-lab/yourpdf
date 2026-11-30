"use client";

import { ChangeEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight, BookOpen, CloudUpload, FileImage, FilePlus2, FileType,
  FileUp, ImageUp, LayoutTemplate, LoaderCircle, PenLine, Sparkles, Trash2,
  type LucideIcon,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import Button from "@/components/arc/button/button";
import {
  deleteProject, EbookElement, EbookPage, EbookProject, listProjects, makePage,
  makeProject, newId, saveProject,
} from "./model";
import styles from "./creator.module.css";
import { importWordAsEditablePages } from "./import-word";

type ImportMode = "editable" | "preserve";
type PdfTextItem = { str?: string; width?: number; height?: number; transform?: number[]; fontName?: string; hasEOL?: boolean };

function editorFontForPdf(fontName: string) {
  if (/courier|mono|console/i.test(fontName)) return "Courier New";
  if (/times|serif|georgia|garamond/i.test(fontName)) return "Times New Roman";
  return "Arial";
}

const templates = [
  { id: "editorial", name: "Editorial report", detail: "Airy typography, warm paper, clean chapters", accent: "#f3eee7", icon: BookOpen },
  { id: "journal", name: "Modern journal", detail: "Confident pink accents and simple layouts", accent: "#fdeaf2", icon: PenLine },
  { id: "photo", name: "Photo story", detail: "Image-led pages with refined captions", accent: "#e9eef0", icon: FileImage },
];

function buildTemplate(templateId: string, title: string, size: string) {
  const project = makeProject(size);
  const cover = project.pages[0];
  const chapter = makePage(project.width, project.height, "chapter");
  const content = makePage(project.width, project.height, "content");
  if (templateId === "journal") {
    cover.background = "#fff7fa";
    cover.elements[0] = { ...cover.elements[0], text: title || "A fresh perspective", color: "#21151b", fontFamily: "Georgia", fontSize: 35 };
    cover.elements[2] = { ...cover.elements[2], text: "YOUR NAME", color: "#c83778" };
    chapter.background = "#fff7fa";
    chapter.elements[2].background = "#e64f91";
    content.background = "#fffdfd";
  } else if (templateId === "photo") {
    cover.background = "#edf1f2";
    cover.elements[0] = { ...cover.elements[0], text: title || "A visual story", fontFamily: "Arial", fontSize: 35 };
    cover.elements[1] = { ...cover.elements[1], text: "An image-led collection" };
    chapter.background = "#f3f5f4";
    content.background = "#fbfcfb";
  } else {
    cover.background = "#faf8f5";
    cover.elements[0] = { ...cover.elements[0], text: title || "A considered guide" };
  }
  chapter.elements[0].text = "CHAPTER 01";
  chapter.elements[2].background ??= "#e65d9e";
  content.elements = [
    { id: newId(), type: "text", x: 10, y: 9, w: 80, h: 8, text: "Introduction", fontFamily: "Georgia", fontSize: 25, color: "#202020", bold: true },
    { id: newId(), type: "text", x: 10, y: 21, w: 80, h: 29, text: "Start with a clear idea. Add your own writing, images, and details to make this page yours.\n\nUse the left panel to add content and the properties panel to refine its style.", fontFamily: "Arial", fontSize: 13, color: "#555555" },
    { id: newId(), type: "line", x: 10, y: 16, w: 22, h: 0.25, background: "#e65d9e" },
    { id: newId(), type: "pageNumber", x: 46, y: 94, w: 8, h: 3, text: "1", fontFamily: "Arial", fontSize: 9, color: "#777777", align: "center" },
  ];
  project.title = title || (templateId === "photo" ? "A visual story" : templateId === "journal" ? "Modern journal" : "Editorial report");
  project.pages = [cover, chapter, content];
  return project;
}

function applyCustomDimensions(project: EbookProject, widthMm: number, heightMm: number) {
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm < 80 || heightMm < 80 || widthMm > 1000 || heightMm > 1000) {
    throw new Error("Enter custom page dimensions between 80 and 1000 mm.");
  }
  project.width = widthMm / 25.4 * 72;
  project.height = heightMm / 25.4 * 72;
  project.pages = project.pages.map((page) => ({ ...page, width: project.width, height: project.height }));
  return project;
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

async function extractPdfPages(file: File, mode: ImportMode): Promise<EbookPage[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: EbookPage[] = [];
  const pageCount = Math.min(pdf.numPages, 40);
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const sourcePage = await pdf.getPage(pageNumber);
    const viewport = sourcePage.getViewport({ scale: 1 });
    const page = makePage(viewport.width, viewport.height, "content");
    page.title = `Imported page ${pageNumber}`;
    const textContent = await sourcePage.getTextContent();
    const textItems = textContent.items as PdfTextItem[];
    const textStyles = textContent.styles as Record<string, { fontFamily?: string }>;
    const blocks: EbookElement[] = [];
    for (const item of textItems.slice(0, 5000)) {
      const value = item.str?.trim();
      const transform = item.transform;
      if (!value || !transform || transform.length < 6) continue;
      const fontSize = Math.max(6, Math.min(72, Math.hypot(transform[0], transform[1])));
      const [viewportX, baseline] = viewport.convertToViewportPoint(transform[4], transform[5]);
      const x = (viewportX / viewport.width) * 100;
      const y = ((baseline - fontSize * 1.15) / viewport.height) * 100;
      const width = ((item.width ?? value.length * fontSize * 0.5) / viewport.width) * 100;
      const height = (Math.max(item.height ?? fontSize, fontSize * 1.35) / viewport.height) * 100;
      const fontName = `${textStyles[item.fontName ?? ""]?.fontFamily ?? ""} ${item.fontName ?? ""}`;
      blocks.push({
        id: newId(), type: "text", x: Math.max(0, Math.min(x, 96)), y: Math.max(0, Math.min(y, 96)),
        w: Math.max(3, Math.min(width, 100 - Math.max(0, x))), h: Math.max(1.5, Math.min(height, 100 - Math.max(0, y))),
        text: value, fontFamily: editorFontForPdf(fontName), fontSize, color: "#252525",
        bold: /bold|black|heavy|demi|semibold/i.test(fontName), italic: /italic|oblique/i.test(fontName),
      });
    }
    page.elements = blocks;
    const thumbnailScale = Math.min(1, 360 / Math.max(viewport.width, viewport.height));
    const thumbnailViewport = sourcePage.getViewport({ scale: thumbnailScale });
    const thumbnailCanvas = document.createElement("canvas");
    thumbnailCanvas.width = Math.ceil(thumbnailViewport.width);
    thumbnailCanvas.height = Math.ceil(thumbnailViewport.height);
    const thumbnailContext = thumbnailCanvas.getContext("2d", { alpha: false });
    if (thumbnailContext) {
      await sourcePage.render({ canvas: thumbnailCanvas, canvasContext: thumbnailContext, viewport: thumbnailViewport } as Parameters<typeof sourcePage.render>[0]).promise;
      page.thumbnailImage = thumbnailCanvas.toDataURL("image/jpeg", 0.74);
    }
    thumbnailCanvas.width = 0;
    thumbnailCanvas.height = 0;
    if (mode === "preserve" && !blocks.length) {
      const renderScale = Math.min(1.4, 1500 / Math.max(viewport.width, viewport.height));
      const renderViewport = sourcePage.getViewport({ scale: renderScale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(renderViewport.width);
      canvas.height = Math.ceil(renderViewport.height);
      const context = canvas.getContext("2d", { alpha: false });
      if (context) {
        await sourcePage.render({ canvas, canvasContext: context, viewport: renderViewport } as Parameters<typeof sourcePage.render>[0]).promise;
        page.backgroundImage = canvas.toDataURL("image/jpeg", 0.87);
      }
      canvas.width = 0;
      canvas.height = 0;
    }
    pages.push(page);
  }
  return pages;
}

async function createSearchablePdf(file: File): Promise<File> {
  const formData = new FormData();
  formData.set("file", file, file.name);
  const response = await fetch("/api/documents/ocr", { method: "POST", body: formData });
  const result = await response.json().catch(() => null) as { error?: string; downloadUrl?: string } | null;
  if (!response.ok || !result?.downloadUrl) {
    throw new Error(result?.error ?? "The OCR service could not add an editable text layer.");
  }
  const pdfResponse = await fetch(result.downloadUrl);
  if (!pdfResponse.ok) throw new Error("The OCR text layer could not be downloaded.");
  return new File([await pdfResponse.blob()], file.name, { type: "application/pdf" });
}

export function CreatorHome() {
  const router = useRouter();
  const pdfInput = useRef<HTMLInputElement>(null);
  const wordInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [pageSize, setPageSize] = useState("A4");
  const [customWidth, setCustomWidth] = useState("210");
  const [customHeight, setCustomHeight] = useState("297");
  const [projectTitle, setProjectTitle] = useState("");
  const [importMode, setImportMode] = useState<ImportMode>("editable");
  const [projects, setProjects] = useState<EbookProject[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => { void listProjects().then(setProjects).catch(() => setMessage("Local project storage is not available in this browser.")); }, []);

  const create = async (project: EbookProject) => {
    setBusy(true);
    setMessage("");
    try {
      await saveProject(project);
      router.push(`/creator/editor/${project.id}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this project.");
      setBusy(false);
    }
  };

  const blankProject = () => {
    const custom = pageSize === "Custom" ? { width: Number(customWidth), height: Number(customHeight) } : undefined;
    if (custom && (!Number.isFinite(custom.width) || !Number.isFinite(custom.height) || custom.width < 80 || custom.height < 80 || custom.width > 1000 || custom.height > 1000)) {
      setMessage("Enter custom page dimensions between 80 and 1000 mm.");
      return;
    }
      const project = makeProject(pageSize, custom);
    if (projectTitle.trim()) project.title = projectTitle.trim();
    void create(project);
  };

  const uploadPdf = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) { setMessage("For guest storage, choose a PDF smaller than 40 MB."); return; }
    setBusy(true); setMessage("Reading PDF pages and editable text…");
    try {
      let pages = await extractPdfPages(file, importMode);
      if (!pages.length) throw new Error("No PDF pages could be read.");
      if (pages.some((page) => !page.elements.some((element) => element.type === "text"))) {
        setMessage("Adding editable text layers to pages that need OCR…");
        try {
          const searchablePdf = await createSearchablePdf(file);
          const ocrPages = await extractPdfPages(searchablePdf, importMode);
          pages = pages.map((page, index) => {
            if (page.elements.some((element) => element.type === "text")) return page;
            const ocrPage = ocrPages[index];
            if (ocrPage?.elements.some((element) => element.type === "text")) return ocrPage;
            return importMode === "editable" && page.thumbnailImage
              ? { ...page, backgroundImage: page.thumbnailImage }
              : page;
          });
        } catch (error) {
          const hasEditableText = pages.some((page) => page.elements.some((element) => element.type === "text"));
          if (!hasEditableText) throw error;
          pages = pages.map((page) => !page.elements.some((element) => element.type === "text") && page.thumbnailImage
            ? { ...page, backgroundImage: page.thumbnailImage }
            : page);
        }
      }
      if (pages.length === 40) setMessage("Imported the first 40 pages. You can add more pages in the editor.");
      const firstPage = pages[0];
      const project = makeProject("Custom", { width: firstPage.width / 72 * 25.4, height: firstPage.height / 72 * 25.4 });
      project.title = file.name.replace(/\.pdf$/i, "") || "Imported ebook";
      project.pages = pages;
      const importedAssets = new Map<string, string>();
      for (const importedPage of pages) {
        if (importedPage.backgroundImage) importedAssets.set(importedPage.backgroundImage, `Page background ${importedAssets.size + 1}`);
        for (const element of importedPage.elements) if (element.type === "image" && element.src) importedAssets.set(element.src, `Imported image ${importedAssets.size + 1}`);
      }
      project.assets = Array.from(importedAssets, ([src, name]) => ({ id: newId(), name, src }));
      await saveProject(project);
      router.push(`/creator/editor/${project.id}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not read this PDF.");
      setBusy(false);
    }
  };

  const uploadWord = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) { setMessage("Choose a Word document smaller than 40 MB."); return; }
    setBusy(true); setMessage(importMode === "editable" ? "Reading editable Word paragraphs…" : "Converting the Word document to preserve its layout…");
    try {
      let pages: EbookPage[] | null = null;
      if (importMode === "editable" && /\.(docx|docm)$/i.test(file.name)) {
        try { pages = await importWordAsEditablePages(file); }
        catch (error) { setMessage(`${error instanceof Error ? error.message : "Could not read this Word file."} Trying the document converter…`); }
      }
      if (!pages?.length) {
        const form = new FormData(); form.set("file", file);
        const response = await fetch("/api/documents/word-to-pdf?download=1", { method: "POST", body: form });
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(body?.error ?? "The Word conversion service is not available right now.");
        }
        const pdf = new File([await response.blob()], file.name.replace(/\.(docx?|docm)$/i, ".pdf"), { type: "application/pdf" });
        pages = await extractPdfPages(pdf, importMode);
      }
      const firstPage = pages[0];
      if (!firstPage) throw new Error("No content could be imported from the Word document.");
      const project = makeProject("Custom", { width: firstPage.width / 72 * 25.4, height: firstPage.height / 72 * 25.4 });
      project.title = file.name.replace(/\.(docx?|docm)$/i, "") || "Imported Word document";
      project.pages = pages;
      const uniqueImages = new Map<string, string>();
      for (const importedPage of pages) for (const element of importedPage.elements) if (element.type === "image" && element.src) uniqueImages.set(element.src, `Imported image ${uniqueImages.size + 1}`);
      project.assets = Array.from(uniqueImages, ([src, name]) => ({ id: newId(), name, src }));
      await saveProject(project);
      router.push(`/creator/editor/${project.id}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not import this Word document."); setBusy(false); }
  };

  const uploadImages = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    if (files.length > 30 || files.some((file) => file.size > 12 * 1024 * 1024)) { setMessage("Choose up to 30 images, each smaller than 12 MB."); return; }
    setBusy(true); setMessage("Preparing image pages…");
    try {
      const project = pageSize === "Custom" ? applyCustomDimensions(makeProject("A4"), Number(customWidth), Number(customHeight)) : makeProject(pageSize);
      const pages: EbookPage[] = [project.pages[0]];
      project.assets = [];
      for (const file of files) {
        if (!file.type.startsWith("image/")) continue;
        const src = await readAsDataUrl(file);
        project.assets.push({ id: newId(), name: file.name, src });
        const page = makePage(project.width, project.height);
        page.title = file.name;
        page.elements = [
          { id: newId(), type: "image", x: 8, y: 8, w: 84, h: 72, src, radius: 0 },
          { id: newId(), type: "text", x: 9, y: 84, w: 82, h: 7, text: file.name.replace(/\.[^.]+$/, ""), fontFamily: "Arial", fontSize: 12, color: "#555555", align: "center" },
        ];
        pages.push(page);
      }
      if (pages.length === 1) throw new Error("Please choose supported image files.");
      project.pages = pages;
      project.title = projectTitle.trim() || "Image ebook";
      await create(project);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not import the images."); setBusy(false); }
  };

  const startTemplate = (id: string) => {
    try {
      const project = buildTemplate(id, projectTitle.trim(), pageSize === "Custom" ? "A4" : pageSize);
      if (pageSize === "Custom") applyCustomDimensions(project, Number(customWidth), Number(customHeight));
      void create(project);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Invalid page size."); }
  };

  const createFromPrompt = () => {
    const topic = projectTitle.trim();
    let project = buildTemplate("editorial", topic || "A practical guide", pageSize === "Custom" ? "A4" : pageSize);
    if (pageSize === "Custom") {
      try { project = applyCustomDimensions(project, Number(customWidth), Number(customHeight)); }
      catch (error) { setMessage(error instanceof Error ? error.message : "Invalid page size."); return; }
    }
    project.title = topic || "AI ebook starter";
    project.pages[0].elements[0].text = topic || "A practical guide";
    project.pages.splice(1, 0,
      makePage(project.width, project.height, "chapter"),
      makePage(project.width, project.height, "content"),
      makePage(project.width, project.height, "chapter"),
      makePage(project.width, project.height, "content"),
    );
    const chapterPages = project.pages.filter((page) => page.kind === "chapter");
    chapterPages[0].elements[1].text = "Start with the essentials";
    chapterPages[1].elements[0].text = "CHAPTER 02";
    chapterPages[1].elements[1].text = "Put the ideas into practice";
    for (const page of project.pages.filter((item) => item.kind === "content")) {
      page.elements = [
        { id: newId(), type: "text", x: 10, y: 9, w: 80, h: 8, text: page.title === "New page" ? "Key ideas" : page.title, fontFamily: "Georgia", fontSize: 24, color: "#202020", bold: true },
        { id: newId(), type: "text", x: 10, y: 21, w: 80, h: 33, text: `Explore ${topic || "your subject"} through clear examples, practical advice, and a point of view that feels like your own. Replace this outline with your writing as you build the ebook.`, fontFamily: "Arial", fontSize: 13, color: "#555555" },
      ];
    }
    setMessage("Created an editable guided outline. Connect an AI provider to generate custom prose from prompts.");
    void create(project);
  };

  const openProject = (project: EbookProject) => router.push(`/creator/editor/${project.id}`);
  const removeProject = async (id: string) => {
    await deleteProject(id);
    setProjects((current) => current.filter((project) => project.id !== id));
  };
  const duplicateProject = async (project: EbookProject) => {
    const copy = structuredClone(project);
    copy.id = newId(); copy.title = `${project.title} copy`; copy.createdAt = Date.now(); copy.updatedAt = Date.now(); copy.expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    copy.pages = copy.pages.map((page) => ({ ...page, id: newId(), elements: page.elements.map((element) => ({ ...element, id: newId() })) }));
    await saveProject(copy); setProjects((current) => [copy, ...current]);
  };

  const importActions: { icon: LucideIcon; title: string; note: string; target: "pdf" | "word" | "image" }[] = [
    { icon: FileUp, title: "Upload existing PDF", note: "Import pages and editable text", target: "pdf" },
    { icon: FileType, title: "Upload Word document", note: "DOCX and DOC, converted to editable pages", target: "word" },
    { icon: ImageUp, title: "Import images", note: "Make image-led pages from uploads", target: "image" },
  ];

  return (
    <>
      <SiteHeader />
      <main className={styles.home}>
        <div className={styles.homeWrap}>
          <div className={styles.eyebrow}><Sparkles size={15} /> CREATOR STUDIO</div>
          <div className={styles.homeHeading}>
            <div><h1>Make something worth reading.</h1><p>Start from a blank page, a polished layout, or the documents you already have.</p></div>
            <label className={styles.sizeSelect}>Page size<select value={pageSize} onChange={(event) => setPageSize(event.target.value)}><option>A4</option><option>A5</option><option>US Letter</option><option>Square</option><option>Custom</option></select></label>
          </div>
          {pageSize === "Custom" && <div className={styles.customDimensions}><span>Custom dimensions</span><label>Width (mm)<input type="number" min={80} max={1000} value={customWidth} onChange={(event) => setCustomWidth(event.target.value)} /></label><label>Height (mm)<input type="number" min={80} max={1000} value={customHeight} onChange={(event) => setCustomHeight(event.target.value)} /></label></div>}
          <label className={styles.titleField}>Project title <input value={projectTitle} onChange={(event) => setProjectTitle(event.target.value)} placeholder="Give your ebook a name" maxLength={100} /></label>

          <section className={styles.startSection} aria-labelledby="start-heading">
            <div className={styles.sectionHeading}><h2 id="start-heading">Start creating</h2><span>Choose a starting point</span></div>
            <div className={styles.actionGrid}>
              <article className={`${styles.startCard} ${styles.blankCard}`}>
                <span className={styles.startIcon} aria-hidden="true"><FilePlus2 /></span><strong>Start with a blank ebook</strong><small>Build your book page by page, with full control over every layout.</small>
                <Button className={styles.cardButton} size="sm" loading={busy} onClick={blankProject}>Create blank ebook</Button>
              </article>
              <article className={`${styles.startCard} ${styles.templateStartCard}`}>
                <span className={styles.startIcon} aria-hidden="true"><LayoutTemplate /></span><strong>Choose a template</strong><small>Start with a refined cover, chapter dividers, and ready-made pages.</small>
                <Button className={styles.cardButton} variant="secondary" size="sm" disabled={busy} onClick={() => document.getElementById("creator-templates")?.scrollIntoView({ behavior: "smooth" })}>Explore templates</Button>
              </article>
              <article className={`${styles.startCard} ${styles.aiCard}`}>
                <span className={styles.startIcon} aria-hidden="true"><Sparkles /></span><strong>Create an ebook with AI</strong><small>Generate an editable topic outline. Custom AI writing needs a configured provider.</small>
                <Button className={styles.cardButton} variant="secondary" size="sm" disabled={busy} onClick={createFromPrompt}>Create outline</Button>
              </article>
            </div>
          </section>

          <section className={styles.startSection} aria-labelledby="import-heading">
            <div className={styles.sectionHeading}><h2 id="import-heading">Bring your content</h2><span>Keep your text editable in the studio</span></div>
            <div className={styles.importOptions}>
              {importActions.map(({ icon: Icon, title, note, target }) => <button className={styles.importCard} key={title} onClick={() => { if (target === "pdf") pdfInput.current?.click(); else if (target === "word") wordInput.current?.click(); else imageInput.current?.click(); }} disabled={busy}><span className={styles.importIcon}><Icon size={22} strokeWidth={1.8} /></span><span><strong>{title}</strong><small>{note}</small></span><CloudUpload className={styles.importArrow} size={18} aria-hidden="true" /></button>)}
            </div>
            <div className={styles.importMode}><span>Document import mode</span><button aria-pressed={importMode === "editable"} className={importMode === "editable" ? styles.modeActive : ""} onClick={() => setImportMode("editable")}>Editable layout</button><button aria-pressed={importMode === "preserve"} className={importMode === "preserve" ? styles.modeActive : ""} onClick={() => setImportMode("preserve")}>Preserve original layout</button><small>Preserved pages use a page preview as a background with imported text blocks kept separately editable.</small></div>
          </section>

          <section className={styles.startSection} id="creator-templates" aria-labelledby="templates-heading">
            <div className={styles.sectionHeading}><h2 id="templates-heading">A good place to begin</h2><span>Complete starter layouts</span></div>
            <div className={styles.templateGrid}>{templates.map((template) => { const Icon = template.icon; return <button key={template.id} className={styles.templateCard} onClick={() => startTemplate(template.id)} disabled={busy}><span className={styles.templatePreview} style={{ background: template.accent }}><span className={styles.templatePaper}><span /><span /><span /></span><Icon size={26} aria-hidden="true" /></span><strong>{template.name}</strong><small>{template.detail}</small><span className={styles.templateUse}>Use template <ArrowRight size={16} aria-hidden="true" /></span></button>; })}</div>
          </section>

          <section className={styles.savedSection} aria-labelledby="saved-heading">
            <div className={styles.sectionHeading}><h2 id="saved-heading">Your ebooks</h2><span>Saved on this device · guest projects expire after 30 days</span></div>
            {projects.length ? <div className={styles.projectList}>{projects.map((project) => <article key={project.id} className={styles.projectRow}><button className={styles.projectOpen} onClick={() => openProject(project)}><span className={styles.projectCover}><BookOpen size={19} /></span><span><strong>{project.title}</strong><small>{project.pages.length} pages · {project.pageSize} · edited {new Date(project.updatedAt).toLocaleDateString()}</small></span></button><Button variant="ghost" size="sm" className={styles.projectAction} aria-label={`Duplicate ${project.title}`} title="Duplicate project" onClick={() => void duplicateProject(project)}><FilePlus2 size={16} /></Button><Button variant="danger" size="sm" className={styles.projectAction} aria-label={`Delete ${project.title}`} title="Delete project" onClick={() => void removeProject(project.id)}><Trash2 size={16} /></Button></article>)}</div> : <div className={styles.emptyProjects}><BookOpen size={20} /><span>Your saved ebooks will appear here.</span></div>}
          </section>

          <input ref={pdfInput} className={styles.hiddenInput} type="file" accept="application/pdf,.pdf" onChange={(event) => void uploadPdf(event)} />
          <input ref={wordInput} className={styles.hiddenInput} type="file" accept=".docx,.doc,.docm,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword" onChange={(event) => void uploadWord(event)} />
          <input ref={imageInput} className={styles.hiddenInput} type="file" accept="image/*" multiple onChange={(event) => void uploadImages(event)} />
          {(busy || message) && <div className={styles.feedback} role="status">{busy && <LoaderCircle className={styles.spin} size={17} />}{message || "Opening your ebook…"}<button onClick={() => setMessage("")} aria-label="Dismiss">×</button></div>}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
