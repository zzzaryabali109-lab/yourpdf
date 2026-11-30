"use client";

import { ChangeEvent, CSSProperties, DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Button from "@/components/arc/button/button";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowLeft, ArrowUp, BookOpen, Check, ChevronDown,
  ChevronLeft, ChevronRight, Circle, Copy, Download, FileText,
  Group, Grip, History, ImagePlus, Layers, Lock, Maximize, Minus, PanelRightOpen, Plus,
  Redo2, Save, Shapes, Square, Trash2, Type, Undo2, Unlock, Ungroup, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { getProject, EbookElement, EbookPage, EbookProject, EbookPageKind, EbookProjectVersion, listProjectVersions, MAX_PROJECT_PAGES, newId, restoreProjectVersion, saveProject, saveProjectVersion } from "../model";
import { exportProjectDocx, exportProjectEpub, exportProjectPdf } from "../exports";
import styles from "./editor.module.css";

type SidebarTab = "pages" | "elements" | "uploads" | "templates";
type SaveState = "loading" | "saved" | "saving" | "error";
type DragMode = "move" | "nw" | "ne" | "sw" | "se";
type DragSession = { pointerId: number; mode: DragMode; startX: number; startY: number; pageRect: DOMRect; initial: EbookElement[]; pageId: string };

const fonts = ["Arial", "Georgia", "Times New Roman", "Verdana", "Trebuchet MS", "Garamond", "Courier New"];
const cannedTemplates: { label: string; kind: EbookPageKind; background: string; title: string }[] = [
  { label: "Chapter opener", kind: "chapter", background: "#faf8f5", title: "A new chapter" },
  { label: "Editorial page", kind: "content", background: "#ffffff", title: "An editorial page" },
  { label: "Soft pink page", kind: "content", background: "#fff7fa", title: "A softer page" },
];

function clone<T>(value: T): T { return structuredClone(value); }
function percent(value: number) { return `${Math.round(value * 10) / 10}%`; }
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function fileName(title: string) { return title.replace(/[<>:"/\\|?*\x00-\x1F]/g, "-").trim() || "ebook"; }
function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Could not read that image.")); reader.readAsDataURL(file);
  });
}

function elementStyle(element: EbookElement): CSSProperties {
  return {
    left: percent(element.x), top: percent(element.y), width: percent(element.w), height: percent(element.h),
    transform: `rotate(${element.rotate ?? 0}deg)`, opacity: element.opacity ?? 1,
    color: element.color ?? "#242424", background: element.type === "text" ? element.background ?? "transparent" : element.background,
    fontFamily: element.fontFamily ?? "Arial", fontSize: `${element.fontSize ?? 14}px`, fontWeight: element.bold ? 700 : 400,
    fontStyle: element.italic ? "italic" : "normal", textDecoration: element.underline ? "underline" : "none",
    textAlign: element.align ?? "left", borderRadius: `${element.radius ?? 0}px`,
  };
}

function thumbnailElementStyle(element: EbookElement, page: EbookPage): CSSProperties {
  const isImage = element.type === "image" && Boolean(element.src);
  const isPainted = element.type === "shape" || element.type === "line";
  return {
    left: percent(element.x), top: percent(element.y), width: percent(element.w), height: percent(element.h),
    transform: `rotate(${element.rotate ?? 0}deg)`, opacity: element.opacity ?? 1,
    color: element.color ?? "#242424", backgroundColor: isPainted ? element.background : element.background ?? "transparent",
    backgroundImage: isImage ? `url(${element.src})` : undefined,
    backgroundSize: isImage ? (element.fit === "cover" ? "cover" : "contain") : undefined,
    backgroundPosition: "center", backgroundRepeat: "no-repeat",
    borderRadius: element.type === "shape" && element.shape === "circle" ? "50%" : `${element.radius ?? 0}px`,
    fontFamily: element.fontFamily ?? "Arial",
    fontSize: `clamp(1px,${((element.fontSize ?? 12) / page.width) * 100}cqw,8px)`,
    fontWeight: element.bold ? 700 : 400, fontStyle: element.italic ? "italic" : "normal",
    textDecoration: element.underline ? "underline" : "none", textAlign: element.align ?? "left",
  };
}

export function CreatorEditor({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [project, setProject] = useState<EbookProject | null>(null);
  const [loadingError, setLoadingError] = useState("");
  const [tab, setTab] = useState<SidebarTab>("pages");
  const [activePageId, setActivePageId] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [zoom, setZoom] = useState(.72);
  const [savedMessage, setSavedMessage] = useState("");
  const [preview, setPreview] = useState(false);
  const [spread, setSpread] = useState(false);
  const [mobilePreview, setMobilePreview] = useState(false);
  const [mobilePropsOpen, setMobilePropsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<EbookProjectVersion[]>([]);
  const [pageSelection, setPageSelection] = useState<string[]>([]);
  const [uploadFiles, setUploadFiles] = useState<string[]>([]);
  const [uploadNames, setUploadNames] = useState<string[]>([]);
  const importImageRef = useRef<HTMLInputElement>(null);
  const backgroundImageRef = useRef<HTMLInputElement>(null);
  const replaceImageRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pageSurfaceRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const loadedRef = useRef(false);
  const projectRef = useRef<EbookProject | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const historyRef = useRef<EbookProject[]>([]);
  const redoRef = useRef<EbookProject[]>([]);
  const clipboardRef = useRef<EbookElement[]>([]);
  const textEditSnapshotRef = useRef<EbookProject | null>(null);
  const page = useMemo(() => project?.pages.find((item) => item.id === activePageId) ?? project?.pages[0] ?? null, [project, activePageId]);
  const selected = useMemo(() => page?.elements.filter((element) => selectedIds.includes(element.id)) ?? [], [page, selectedIds]);
  const single = selected.length === 1 ? selected[0] : null;

  useEffect(() => {
    let active = true;
    void getProject(projectId).then((saved) => {
      if (!active) return;
      if (!saved || saved.expiresAt <= Date.now()) { setLoadingError("This guest project has expired or is no longer on this device."); setSaveState("error"); return; }
      const removedPageImages = new Set<string>();
      const cleanedPages = saved.pages.map((item) => {
        const isImportedPdfPage = /^Imported page \d+$/i.test(item.title);
        const hasEditableText = item.elements.some((element) => element.type === "text");
        if (!isImportedPdfPage || !hasEditableText || !item.backgroundImage) return item;
        removedPageImages.add(item.backgroundImage);
        return { ...item, thumbnailImage: item.thumbnailImage ?? item.backgroundImage, backgroundImage: undefined, backgroundAssetId: undefined };
      });
      const migrated = removedPageImages.size
        ? { ...saved, pages: cleanedPages, assets: saved.assets?.filter((asset) => !removedPageImages.has(asset.src)) }
        : saved;
      setProject(migrated); projectRef.current = migrated; setActivePageId(migrated.pages[0]?.id ?? "");
      setUploadFiles(migrated.assets?.map((asset) => asset.src) ?? []); setUploadNames(migrated.assets?.map((asset) => asset.name) ?? []);
      void listProjectVersions(projectId).then(setVersions).catch(() => setVersions([]));
      loadedRef.current = true; setSaveState("saved");
    }).catch((error) => { if (active) { setLoadingError(error instanceof Error ? error.message : "Could not open project storage."); setSaveState("error"); } });
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    if (!project || !loadedRef.current || dragRef.current) return;
    setSaveState("saving");
    const timer = window.setTimeout(() => {
      void saveProject(project).then(() => setSaveState("saved")).catch((error) => {
        setSaveState("error"); setSavedMessage(error instanceof Error ? error.message : "Autosave failed. Use Save Project to retry.");
      });
    }, 850);
    return () => window.clearTimeout(timer);
  }, [project]);

  const pageIdForFit = page?.id;
  const pageWidthForFit = page?.width;
  const pageHeightForFit = page?.height;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !pageWidthForFit || !pageHeightForFit) return;
    const observer = new ResizeObserver(([entry]) => {
      const widthFit = (entry.contentRect.width - 76) / pageWidthForFit;
      const heightFit = (entry.contentRect.height - 68) / pageHeightForFit;
      setZoom(Math.max(.22, Math.min(1.3, Math.min(widthFit, heightFit))));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [pageIdForFit, pageWidthForFit, pageHeightForFit]);

  const syncHistoryButtons = useCallback(() => {
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(redoRef.current.length > 0);
  }, []);

  const remember = useCallback((snapshot: EbookProject) => {
    historyRef.current.push(clone(snapshot));
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    syncHistoryButtons();
  }, [syncHistoryButtons]);

  const commit = useCallback((change: (current: EbookProject) => EbookProject) => {
    const current = projectRef.current;
    if (!current) return;
    remember(current);
    const now = Date.now();
    const updated = change(current);
    const next = { ...updated, updatedAt: now, expiresAt: now + 30 * 24 * 60 * 60 * 1000 };
    projectRef.current = next; setProject(next);
  }, [remember]);

  const updatePage = useCallback((change: (current: EbookPage) => EbookPage) => {
    if (!page) return;
    const pageId = page.id;
    commit((current) => ({ ...current, pages: current.pages.map((item) => item.id === pageId ? change(item) : item) }));
  }, [page, commit]);

  const updateElement = useCallback((id: string, change: Partial<EbookElement>) => {
    updatePage((current) => ({ ...current, elements: current.elements.map((item) => item.id === id ? { ...item, ...change } : item) }));
  }, [updatePage]);

  const addElements = useCallback((items: EbookElement[], newAssets: { id: string; name: string; src: string }[] = []) => {
    const pageId = page?.id;
    if (!pageId) return;
    commit((current) => ({ ...current, assets: newAssets.length ? [...(current.assets ?? []), ...newAssets] : current.assets, pages: current.pages.map((item) => item.id === pageId ? { ...item, elements: [...item.elements, ...items] } : item) }));
    setSelectedIds(items.map((item) => item.id));
  }, [page?.id, commit]);

  const addText = (text = "Double-click to edit") => addElements([{ id: newId(), type: "text", x: 31, y: 37, w: 42, h: 8, text, fontFamily: "Arial", fontSize: 22, color: "#222222" }]);
  const addPageNumber = () => addElements([{ id: newId(), type: "pageNumber", x: 45, y: 95, w: 10, h: 3, text: String((project?.pages.findIndex((item) => item.id === page?.id) ?? 0) + 1), fontFamily: "Arial", fontSize: 10, color: "#6a6a6a", align: "center" }]);

  const addPage = (kind: EbookPageKind = "content") => {
    if (!project || project.pages.length >= MAX_PROJECT_PAGES) { setSavedMessage(`Projects can contain up to ${MAX_PROJECT_PAGES} pages.`); return; }
    const nextPage: EbookPage = { id: newId(), kind, title: kind === "chapter" ? "New chapter" : kind === "backCover" ? "Back cover" : "New page", width: page?.width ?? project.width, height: page?.height ?? project.height, background: "#ffffff", elements: [] };
    if (kind === "chapter") {
      nextPage.background = "#faf8f5";
      nextPage.elements = [
        { id: newId(), type: "text", x: 10, y: 34, w: 80, h: 5, text: `CHAPTER ${String(project.pages.filter((item) => item.kind === "chapter").length + 1).padStart(2, "0")}`, fontSize: 12, color: "#777777", bold: true, align: "center" },
        { id: newId(), type: "text", x: 10, y: 41, w: 80, h: 13, text: "Chapter title", fontFamily: "Georgia", fontSize: 32, color: "#171717", bold: true, align: "center" },
        { id: newId(), type: "line", x: 42, y: 59, w: 16, h: .3, background: "#e65d9e" },
      ];
    }
    if (kind === "backCover") {
      nextPage.background = "#faf8f5";
      nextPage.elements = [
        { id: newId(), type: "text", x: 11, y: 20, w: 78, h: 20, text: "About this book", fontFamily: "Georgia", fontSize: 26, bold: true },
        { id: newId(), type: "text", x: 11, y: 43, w: 78, h: 27, text: "Write a short description that invites readers into your book.", fontSize: 14, color: "#555555" },
      ];
    }
    commit((current) => ({ ...current, pages: [...current.pages, nextPage] }));
    setActivePageId(nextPage.id); setSelectedIds([]); setEditingId(null);
  };

  const duplicatePage = (sourceId: string) => {
    if (!project || project.pages.length >= MAX_PROJECT_PAGES) return;
    const source = project.pages.find((item) => item.id === sourceId); if (!source) return;
    const copy: EbookPage = { ...clone(source), id: newId(), title: `${source.title} copy`, elements: source.elements.map((item) => ({ ...item, id: newId(), groupId: undefined })) };
    const sourceIndex = project.pages.findIndex((item) => item.id === sourceId);
    commit((current) => ({ ...current, pages: [...current.pages.slice(0, sourceIndex + 1), copy, ...current.pages.slice(sourceIndex + 1)] }));
    setActivePageId(copy.id); setSelectedIds([]);
  };

  const deletePages = (ids: string[]) => {
    if (!project || project.pages.length - ids.length < 1) { setSavedMessage("An ebook needs at least one page."); return; }
    const nextPages = project.pages.filter((item) => !ids.includes(item.id));
    commit((current) => ({ ...current, pages: nextPages }));
    if (ids.includes(activePageId)) setActivePageId(nextPages[0].id);
    setPageSelection([]); setSelectedIds([]);
  };

  const movePage = (draggedId: string, targetId: string) => {
    if (!project || draggedId === targetId) return;
    const pages = [...project.pages];
    const from = pages.findIndex((item) => item.id === draggedId); const to = pages.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = pages.splice(from, 1); pages.splice(to, 0, moved);
    commit((current) => ({ ...current, pages }));
  };

  const undo = () => {
    const previous = historyRef.current.pop(); const current = projectRef.current;
    if (!previous || !current) return;
    redoRef.current.push(clone(current)); const restored = { ...previous, updatedAt: Date.now(), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 };
    syncHistoryButtons();
    projectRef.current = restored; setProject(restored); setSelectedIds([]); setSavedMessage("");
  };
  const redo = () => {
    const next = redoRef.current.pop(); const current = projectRef.current;
    if (!next || !current) return;
    historyRef.current.push(clone(current)); const restored = { ...next, updatedAt: Date.now(), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 };
    syncHistoryButtons();
    projectRef.current = restored; setProject(restored); setSelectedIds([]); setSavedMessage("");
  };

  const saveNow = async () => {
    const current = projectRef.current; if (!current) return;
    setSaveState("saving");
    try {
      const { project: savedProject } = await saveProjectVersion(current);
      projectRef.current = savedProject; setProject(savedProject); setVersions(await listProjectVersions(savedProject.id));
      setSaveState("saved"); setSavedMessage("Project saved. A restorable version was added to this device."); window.setTimeout(() => setSavedMessage(""), 3200);
    }
    catch (error) { setSaveState("error"); setSavedMessage(error instanceof Error ? error.message : "Could not save this project."); }
  };

  const restoreVersion = async (version: EbookProjectVersion) => {
    const current = projectRef.current;
    if (!current) return;
    remember(current);
    try {
      const restored = await restoreProjectVersion(projectId, version.id);
      projectRef.current = restored; setProject(restored); setActivePageId(restored.pages[0]?.id ?? ""); setSelectedIds([]); setPageSelection([]);
      setUploadFiles(restored.assets?.map((asset) => asset.src) ?? []); setUploadNames(restored.assets?.map((asset) => asset.name) ?? []);
      setVersionsOpen(false); setSavedMessage(`Restored the saved version from ${new Date(version.savedAt).toLocaleString()}.`);
    } catch (error) { setSavedMessage(error instanceof Error ? error.message : "Could not restore that version."); }
  };

  const addImageFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []); event.target.value = "";
    if (!files.length || !page) return;
    try {
      const items: EbookElement[] = [];
      const assets: { id: string; name: string; src: string }[] = [];
      for (const file of files.slice(0, 10)) {
        if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) continue;
        const src = await fileToDataUrl(file);
        assets.push({ id: newId(), name: file.name, src });
        const item = { id: newId(), type: "image" as const, x: 15 + items.length * 3, y: 18 + items.length * 3, w: 68, h: 55, src, fit: "contain" as const, radius: 0, opacity: 1 };
        items.push(item);
      }
      if (items.length) { addElements(items, assets); setUploadFiles((current) => [...current, ...assets.map((asset) => asset.src)]); setUploadNames((current) => [...current, ...assets.map((asset) => asset.name)]); }
      else setSavedMessage("Choose image files smaller than 12 MB each.");
    } catch (error) { setSavedMessage(error instanceof Error ? error.message : "Could not load images."); }
  };

  const placeUploadedImage = (src: string) => {
    const item: EbookElement = { id: newId(), type: "image", x: 15, y: 18, w: 68, h: 55, src, fit: "contain", radius: 0, opacity: 1 };
    addElements([item]); setTab("pages");
  };

  const dropImageOnPage = async (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!page || !pageSurfaceRef.current) return;
    const rect = pageSurfaceRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(80, ((event.clientX - rect.left) / rect.width) * 100 - 20));
    const y = Math.max(0, Math.min(82, ((event.clientY - rect.top) / rect.height) * 100 - 10));
    const asset = event.dataTransfer.getData("application/x-yourpdf-ebook-image");
    let src = asset;
    const file = event.dataTransfer.files[0];
    let assetEntry: { id: string; name: string; src: string } | undefined;
    if (!src && file?.type.startsWith("image/") && file.size <= 12 * 1024 * 1024) { src = await fileToDataUrl(file); assetEntry = { id: newId(), name: file.name, src }; }
    if (!src) return;
    const item: EbookElement = { id: newId(), type: "image", x, y, w: Math.min(52, 100 - x), h: Math.min(44, 100 - y), src, fit: "contain", opacity: 1 };
    addElements([item], assetEntry ? [assetEntry] : []);
    if (assetEntry) { setUploadFiles((current) => [...current, assetEntry.src]); setUploadNames((current) => [...current, assetEntry.name]); }
  };

  const addTemplatePage = (kind: EbookPageKind, background: string, title: string) => {
    const newPage: EbookPage = { id: newId(), kind, title, width: page?.width ?? project?.width ?? 595, height: page?.height ?? project?.height ?? 842, background, elements: [] };
    if (kind === "chapter") newPage.elements = [
      { id: newId(), type: "text", x: 12, y: 36, w: 76, h: 4, text: "CHAPTER 01", fontSize: 11, color: "#8a757d", align: "center" },
      { id: newId(), type: "text", x: 10, y: 43, w: 80, h: 12, text: title, fontFamily: "Georgia", fontSize: 30, bold: true, align: "center" },
      { id: newId(), type: "line", x: 43, y: 60, w: 14, h: .3, background: "#dc5b96" },
    ];
    else newPage.elements = [
      { id: newId(), type: "text", x: 10, y: 10, w: 80, h: 7, text: title, fontFamily: "Georgia", fontSize: 24, bold: true },
      { id: newId(), type: "line", x: 10, y: 19, w: 25, h: .3, background: "#dc5b96" },
      { id: newId(), type: "text", x: 10, y: 23, w: 80, h: 27, text: "Add your story here. Use clear sections, thoughtful spacing and images that support your ideas.", fontSize: 13, color: "#555555" },
    ];
    commit((current) => ({ ...current, pages: [...current.pages, newPage] })); setActivePageId(newPage.id); setSelectedIds([]); setTab("pages");
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, element: EbookElement, mode: DragMode = "move") => {
    event.preventDefault(); event.stopPropagation();
    if (!page) return;
    if (element.locked) { setSelectedIds([element.id]); return; }
    let nextSelection = selectedIds;
    if (event.shiftKey || event.metaKey || event.ctrlKey) nextSelection = selectedIds.includes(element.id) ? selectedIds.filter((id) => id !== element.id) : [...selectedIds, element.id];
    else if (!selectedIds.includes(element.id)) nextSelection = [element.id];
    if (element.groupId && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      nextSelection = page?.elements.filter((item) => item.groupId === element.groupId).map((item) => item.id) ?? [element.id];
    }
    setSelectedIds(nextSelection);
    const selectedElements = page?.elements.filter((item) => nextSelection.includes(item.id)) ?? [element];
    const rect = pageSurfaceRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { pointerId: event.pointerId, mode, startX: event.clientX, startY: event.clientY, pageRect: rect, initial: clone(selectedElements), pageId: page.id };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current; if (!session || session.pointerId !== event.pointerId) return;
    const dx = (event.clientX - session.startX) / session.pageRect.width * 100;
    const dy = (event.clientY - session.startY) / session.pageRect.height * 100;
    const editedId = session.initial[0]?.id;
    const current = projectRef.current; if (!current) return;
    const next = {
      ...current,
      pages: current.pages.map((target) => target.id !== session.pageId ? target : {
        ...target,
        elements: target.elements.map((item) => {
          const initial = session.initial.find((original) => original.id === item.id); if (!initial || item.locked) return item;
          if (session.mode === "move") return { ...item, x: Math.max(0, Math.min(100 - item.w, initial.x + dx)), y: Math.max(0, Math.min(100 - item.h, initial.y + dy)) };
          if (item.id !== editedId) return item;
          const w0 = initial.w, h0 = initial.h; const minimum = 3;
          if (session.mode === "se") return { ...item, w: Math.max(minimum, Math.min(100 - initial.x, w0 + dx)), h: Math.max(minimum, Math.min(100 - initial.y, h0 + dy)) };
          if (session.mode === "ne") { const nextH = Math.max(minimum, Math.min(initial.y + h0, h0 - dy)); return { ...item, y: initial.y + h0 - nextH, w: Math.max(minimum, Math.min(100 - initial.x, w0 + dx)), h: nextH }; }
          if (session.mode === "sw") { const nextW = Math.max(minimum, Math.min(initial.x + w0, w0 - dx)); return { ...item, x: initial.x + w0 - nextW, w: nextW, h: Math.max(minimum, Math.min(100 - initial.y, h0 + dy)) }; }
          const nextW = Math.max(minimum, Math.min(initial.x + w0, w0 - dx)); const nextH = Math.max(minimum, Math.min(initial.y + h0, h0 - dy));
          return { ...item, x: initial.x + w0 - nextW, y: initial.y + h0 - nextH, w: nextW, h: nextH };
        }),
      }),
    };
    projectRef.current = next; setProject(next);
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current; if (!session || session.pointerId !== event.pointerId) return;
    const current = projectRef.current; dragRef.current = null;
    if (current) {
      const before = clone(current);
      const initialById = new Map(session.initial.map((item) => [item.id, item]));
      before.pages = before.pages.map((item) => item.id === session.pageId ? { ...item, elements: item.elements.map((element) => initialById.get(element.id) ?? element) } : item);
      historyRef.current.push(before); if (historyRef.current.length > 50) historyRef.current.shift(); redoRef.current = []; syncHistoryButtons();
      const final = { ...current, updatedAt: Date.now(), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 };
      projectRef.current = final; setProject(final);
    }
  };

  const groupSelected = (group: boolean) => {
    if (selectedIds.length < 2) return;
    const groupId = group ? newId() : undefined;
    commit((current) => ({ ...current, pages: current.pages.map((item) => item.id !== page?.id ? item : { ...item, elements: item.elements.map((element) => selectedIds.includes(element.id) ? { ...element, groupId } : element) }) }));
  };
  const alignSelected = (alignment: "left" | "center" | "right") => {
    if (!selected.length) return;
    const left = Math.min(...selected.map((item) => item.x)); const right = Math.max(...selected.map((item) => item.x + item.w)); const center = (left + right) / 2;
    commit((current) => ({ ...current, pages: current.pages.map((item) => item.id !== page?.id ? item : { ...item, elements: item.elements.map((element) => selectedIds.includes(element.id) ? { ...element, x: alignment === "left" ? left : alignment === "right" ? right - element.w : center - element.w / 2 } : element) }) }));
  };
  const layerSelected = (front: boolean) => {
    if (!selectedIds.length || !page) return;
    commit((current) => ({ ...current, pages: current.pages.map((item) => {
      if (item.id !== page.id) return item;
      const chosen = item.elements.filter((element) => selectedIds.includes(element.id)); const others = item.elements.filter((element) => !selectedIds.includes(element.id));
      return { ...item, elements: front ? [...others, ...chosen] : [...chosen, ...others] };
    }) }));
  };
  const copySelected = () => { if (selected.length) clipboardRef.current = clone(selected); };
  const pasteElements = () => {
    const copied = clipboardRef.current; if (!copied.length) return;
    const items = copied.map((element) => ({ ...element, id: newId(), groupId: undefined, x: Math.min(100 - element.w, element.x + 3), y: Math.min(100 - element.h, element.y + 3) }));
    addElements(items);
  };
  const duplicateSelected = () => { if (selected.length) { clipboardRef.current = clone(selected); pasteElements(); } };
  const deleteSelected = () => { if (!selectedIds.length) return; updatePage((current) => ({ ...current, elements: current.elements.filter((item) => !selectedIds.includes(item.id)) })); setSelectedIds([]); setEditingId(null); };

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select") || target?.isContentEditable) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
      else if (command && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
      else if (command && event.key.toLowerCase() === "c") { event.preventDefault(); copySelected(); }
      else if (command && event.key.toLowerCase() === "v") { event.preventDefault(); pasteElements(); }
      else if (command && event.key.toLowerCase() === "d") { event.preventDefault(); duplicateSelected(); }
      else if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.length) { event.preventDefault(); deleteSelected(); }
      else if (event.key === "Escape") { setSelectedIds([]); setPreview(false); }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  const renameProject = (title: string) => commit((current) => ({ ...current, title, pages: current.pages.map((item) => item.kind === "cover" ? { ...item, elements: item.elements.map((element) => element.text === "Your ebook title" ? { ...element, text: title || "Your ebook title" } : element) } : item) }));
  const editPageTitle = (title: string) => updatePage((current) => ({ ...current, title }));

  const addTable = () => addText("Topic\tDetails\nFirst item\tAdd details\nSecond item\tAdd details");
  const addTOC = () => {
    if (!project) return;
    if (project.pages.length >= MAX_PROJECT_PAGES) { setSavedMessage(`Projects can contain up to ${MAX_PROJECT_PAGES} pages.`); return; }
    const toc = { id: newId(), type: "text" as const, x: 9, y: 13, w: 82, h: 72, text: `CONTENTS\n\n${project.pages.map((item, index) => `${String(index + 1).padStart(2, "0")}   ${item.title || `Page ${index + 1}`}`).join("\n")}`, fontFamily: "Georgia", fontSize: 18, color: "#333333" };
    const newPage: EbookPage = { id: newId(), kind: "content", title: "Table of contents", width: page?.width ?? project.width, height: page?.height ?? project.height, background: "#ffffff", elements: [toc] };
    commit((current) => ({ ...current, pages: [current.pages[0], newPage, ...current.pages.slice(1)] })); setActivePageId(newPage.id);
  };
  const copyLayoutToNext = () => {
  if (!project || !page) return;
    const index = project.pages.findIndex((item) => item.id === page.id); const target = project.pages[index + 1];
    if (!target) { setSavedMessage("Add another page first to copy this layout to it."); return; }
    commit((current) => ({ ...current, pages: current.pages.map((item) => item.id === target.id ? { ...item, background: page.background, backgroundImage: page.backgroundImage, elements: page.elements.map((element) => ({ ...clone(element), id: newId() })) } : item) }));
  };

  const exportAs = async (format: "pdf" | "print" | "epub" | "docx") => {
    if (!project) return;
    setExportOpen(false); setSaveState("saving"); setSavedMessage("Preparing your download…");
    try {
      await saveProject(project);
      if (format === "pdf" || format === "print") downloadBlob(await exportProjectPdf(project, format === "print"), `${fileName(project.title)}${format === "print" ? "-print" : ""}.pdf`);
      else if (format === "epub") downloadBlob(await exportProjectEpub(project), `${fileName(project.title)}.epub`);
      else downloadBlob(await exportProjectDocx(project), `${fileName(project.title)}.docx`);
      setSaveState("saved"); setSavedMessage("Export is ready."); window.setTimeout(() => setSavedMessage(""), 2500);
    } catch (error) { setSaveState("error"); setSavedMessage(error instanceof Error ? error.message : "Could not export this ebook."); }
  };

  const previewPages = useMemo(() => {
    if (!project || !page) return [];
    if (!spread) return [page];
    const index = project.pages.findIndex((item) => item.id === page.id);
    return project.pages.slice(index, index + 2);
  }, [project, page, spread]);
  const goPreview = (delta: number) => {
    if (!project || !page) return;
    const current = project.pages.findIndex((item) => item.id === page.id);
    const next = Math.max(0, Math.min(project.pages.length - 1, current + delta)); setActivePageId(project.pages[next].id);
  };

  if (!project) return <main className={styles.loadingScreen}>{loadingError ? <div><BookOpen size={24} /><strong>{loadingError}</strong><button onClick={() => router.replace("/creator")}>Back to Creator</button></div> : <span>Opening your ebook…</span>}</main>;
  const totalSelectedPages = pageSelection.length;
  const uploadAssetCount = uploadFiles.length;

  return (
    <main className={styles.editor}>
      <header className={styles.topbar}>
        <Button variant="secondary" size="sm" className={styles.backButton} onClick={() => router.replace("/creator")} aria-label="Back to Creator"><ArrowLeft size={16} /><span>Creator</span></Button>
        <input className={styles.titleInput} aria-label="Ebook title" value={project.title} maxLength={100} onChange={(event) => renameProject(event.target.value)} />
        <span className={`${styles.saveStatus} ${saveState === "error" ? styles.saveError : ""}`}><span className={styles.saveDot}>{saveState === "saving" ? "·" : saveState === "error" ? "!" : <Check size={11} />}</span>{saveState === "saving" ? "Saving…" : saveState === "error" ? "Save issue" : "All changes saved"}</span>
        <div className={styles.topActions}>
          <div className={styles.historyActions}><button onClick={undo} disabled={!canUndo} title="Undo"><Undo2 size={16} /></button><button onClick={redo} disabled={!canRedo} title="Redo"><Redo2 size={16} /></button></div>
          <span className={styles.topDivider} />
          <Button variant="secondary" size="sm" className={styles.toolbarButton} onClick={() => { setPreview(true); setExportOpen(false); }}><BookOpen size={15} /><span>Preview</span></Button>
          <button className={styles.mobilePropsToggle} onClick={() => setMobilePropsOpen((value) => !value)} aria-label="Open element properties"><PanelRightOpen size={15} /></button>
          <Button variant="secondary" size="sm" className={styles.toolbarButton} onClick={() => void saveNow()}><Save size={15} /><span>Save</span></Button>
          <div className={styles.versionWrap}><button className={styles.toolbarButton} onClick={() => { setVersionsOpen((value) => !value); setExportOpen(false); }} aria-expanded={versionsOpen}><History size={15} /><span>Versions</span></button>{versionsOpen && <div className={styles.versionMenu}><strong>Saved versions</strong>{versions.length ? versions.map((version) => <button key={version.id} onClick={() => void restoreVersion(version)}><span><b>{version.title}</b><small>{new Date(version.savedAt).toLocaleString()} · {version.pages.length} pages</small></span><span>Restore</span></button>) : <p>Use Save to create a restorable version.</p>}<small>Up to 5 versions are kept on this device.</small></div>}</div>
          <div className={styles.exportWrap}><Button variant="primary" size="sm" className={styles.primaryToolbarButton} aria-haspopup="menu" aria-expanded={exportOpen} onClick={() => setExportOpen((current) => !current)}><Download size={15} /><span>Export</span><ChevronDown size={13} /></Button>{exportOpen && <div className={styles.exportMenu} role="menu"><button onClick={() => void exportAs("pdf")}>PDF Standard <small>Screen-ready PDF</small></button><button onClick={() => void exportAs("print")}>PDF Print <small>PDF with optimized print settings</small></button><button onClick={() => void exportAs("epub")}>EPUB <small>Reflowable ebook layout</small></button><button onClick={() => void exportAs("docx")}>DOCX <small>Editable text and page breaks; images and exact layout are not included</small></button></div>}</div>
        </div>
      </header>

      <div className={styles.subToolbar}>
        <div className={styles.toolCluster}><button onClick={() => addText("Heading")} title="Add heading"><Type size={15} /> <span>Text</span></button><button onClick={() => importImageRef.current?.click()} title="Upload image"><ImagePlus size={15} /><span>Image</span></button><button onClick={() => addElements([{ id: newId(), type: "shape", x: 38, y: 37, w: 22, h: 14, shape: "rectangle", background: "#e9b7ce" }])} title="Add shape"><Shapes size={15} /><span>Shape</span></button><button onClick={() => addPageNumber()} title="Add page number"><span className={styles.numberIcon}>#</span><span>Page number</span></button><button onClick={() => addTOC()} title="Add a table of contents"><BookOpen size={15} /><span>Contents</span></button></div>
        <div className={styles.zoomActions}><button onClick={() => setZoom((value) => Math.max(.24, value - .08))} aria-label="Zoom out"><ZoomOut size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom((value) => Math.min(1.3, value + .08))} aria-label="Zoom in"><ZoomIn size={14} /></button><button onClick={() => { const stage = stageRef.current; if (!stage || !page) return; setZoom(Math.max(.22, Math.min(1.3, (stage.clientWidth - 76) / page.width, (stage.clientHeight - 68) / page.height))); }} title="Fit page"><Maximize size={14} /></button></div>
      </div>

      <div className={styles.workspaceBody}>
        <aside className={styles.leftPanel}>
          <div className={styles.sidebarTabs}>{(["pages", "elements", "uploads", "templates"] as SidebarTab[]).map((item) => <button key={item} className={tab === item ? styles.sidebarTabActive : ""} onClick={() => setTab(item)}>{item}</button>)}</div>
          <div className={styles.sidebarScroll}>
            {tab === "pages" && <>
              <div className={styles.panelHeading}><span>Pages <small>{project.pages.length}</small></span><Button variant="secondary" size="sm" className={styles.addPageButton} onClick={() => addPage()} aria-label="Add page"><Plus size={16} /></Button></div>
              {totalSelectedPages > 0 && <div className={styles.bulkActions}><span>{totalSelectedPages} selected</span><button onClick={() => deletePages(pageSelection)}><Trash2 size={13} /> Delete</button></div>}
              <div className={styles.pageThumbList}>{project.pages.map((item, index) => <div key={item.id} draggable onDragStart={(event) => { event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.effectAllowed = "move"; }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); movePage(event.dataTransfer.getData("text/plain"), item.id); }} className={`${styles.pageThumbRow} ${item.id === page?.id ? styles.pageThumbActive : ""} ${pageSelection.includes(item.id) ? styles.pageThumbMulti : ""}`}>
                <label className={styles.pageCheck}><input type="checkbox" checked={pageSelection.includes(item.id)} aria-label={`Select page ${index + 1}`} onChange={(event) => setPageSelection((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /></label>
                <button className={styles.pageThumbButton} onClick={() => { setActivePageId(item.id); setSelectedIds([]); setEditingId(null); }}><span className={styles.thumbNumber}>{String(index + 1).padStart(2, "0")}</span><span className={styles.thumbPaper} style={{ backgroundColor: item.background, backgroundImage: item.thumbnailImage || item.backgroundImage ? `url(${item.thumbnailImage ?? item.backgroundImage})` : undefined, aspectRatio: `${item.width}/${item.height}` }}>{!item.thumbnailImage && item.elements.map((element) => <span key={element.id} className={styles.thumbElement} style={thumbnailElementStyle(element, item)}>{element.type === "text" ? element.text : element.type === "pageNumber" ? String(index + 1) : null}</span>)}</span><span className={styles.pageTitle}>{item.title}</span></button>
                <button className={styles.thumbMenu} title="Duplicate page" onClick={() => duplicatePage(item.id)}><Copy size={13} /></button>
              </div>)}</div>
              <div className={styles.pageActions}><button onClick={() => addPage("chapter")}><Plus size={14} /> Chapter divider</button><button onClick={() => addPage("backCover")}><Plus size={14} /> Back cover</button><button onClick={addTOC}><BookOpen size={14} /> Table of contents</button><button onClick={copyLayoutToNext}><Copy size={14} /> Copy layout to next</button></div>
            </>}
            {tab === "elements" && <><div className={styles.panelHeading}><span>Add to page</span></div><div className={styles.elementGrid}><button onClick={() => addText("Double-click to edit")}><Type size={19} /><span>Text box</span></button><button onClick={() => addText("Heading")}><Type size={20} /><span>Heading</span></button><button onClick={() => addText("Subheading")}><Type size={17} /><span>Subheading</span></button><button onClick={() => importImageRef.current?.click()}><ImagePlus size={19} /><span>Image</span></button><button onClick={() => addElements([{ id: newId(), type: "shape", x: 38, y: 36, w: 24, h: 16, shape: "rectangle", background: "#e9b7ce" }])}><Square size={18} /><span>Rectangle</span></button><button onClick={() => addElements([{ id: newId(), type: "shape", x: 38, y: 36, w: 18, h: 18, shape: "circle", background: "#e9b7ce" }])}><Circle size={18} /><span>Circle</span></button><button onClick={() => addElements([{ id: newId(), type: "line", x: 20, y: 50, w: 60, h: .4, background: "#555555" }])}><Minus size={18} /><span>Line</span></button><button onClick={addTable}><Layers size={18} /><span>Table</span></button><button onClick={addPageNumber}><span className={styles.numberIcon}>#</span><span>Page number</span></button><button onClick={() => addText("✦")}><SparklesIcon /><span>Decoration</span></button><button onClick={() => addText("HEADER")}><FileText size={18} /><span>Header</span></button><button onClick={() => addText("FOOTER")}><FileText size={18} /><span>Footer</span></button></div></>}
            {tab === "uploads" && <><div className={styles.panelHeading}><span>Uploads <small>{uploadAssetCount}</small></span><button onClick={() => importImageRef.current?.click()} aria-label="Upload assets"><Plus size={16} /></button></div><button className={styles.uploadDrop} onClick={() => importImageRef.current?.click()}><ImagePlus size={21} /><strong>Upload images</strong><small>PNG, JPG, WebP · up to 12 MB each</small></button><div className={styles.uploadGrid}>{uploadFiles.map((src, index) => <button key={`${src.slice(-16)}-${index}`} draggable onDragStart={(event) => { event.dataTransfer.setData("application/x-yourpdf-ebook-image", src); event.dataTransfer.effectAllowed = "copy"; }} title={`${uploadNames[index] ?? "Uploaded image"} — drag to a page or click to place`} onClick={() => placeUploadedImage(src)}><Image src={src} alt={uploadNames[index] ?? "Uploaded asset"} width={120} height={80} unoptimized /><span>{uploadNames[index] ?? "Image"}</span></button>)}</div></>}
            {tab === "templates" && <><div className={styles.panelHeading}><span>Page layouts</span></div><p className={styles.panelDescription}>Add a ready-made page to your project.</p>{cannedTemplates.map((item) => <button key={item.label} className={styles.layoutTemplate} onClick={() => addTemplatePage(item.kind, item.background, item.title)}><span className={styles.layoutPreview} style={{ background: item.background }}><i /><i /><i /></span><span><strong>{item.label}</strong><small>{item.kind === "chapter" ? "Chapter layout" : "Content layout"}</small></span><Plus size={15} /></button>)}<button className={styles.layoutTemplate} onClick={() => addPage("cover")}><span className={styles.layoutPreview}><BookOpen size={19} /></span><span><strong>Cover page</strong><small>Front cover layout</small></span><Plus size={15} /></button></>}
          </div>
        </aside>

        <section className={styles.canvasStage} ref={stageRef} aria-label="Ebook page workspace" onPointerDown={(event) => { if (event.target === pageSurfaceRef.current) setSelectedIds([]); }}>
          <div className={styles.canvasTopline}><span>{page?.kind === "cover" ? "FRONT COVER" : page?.kind === "backCover" ? "BACK COVER" : page?.kind === "chapter" ? "CHAPTER DIVIDER" : `PAGE ${String((project.pages.findIndex((item) => item.id === page?.id) ?? 0) + 1).padStart(2, "0")}`}</span><span>{project.pageSize} · {page?.width.toFixed(0)} × {page?.height.toFixed(0)} pt</span></div>
          {page && <div className={styles.pageFrame} style={{ width: `${page.width * zoom}px`, height: `${page.height * zoom}px` }}>
            <div ref={pageSurfaceRef} className={styles.pageSurface} style={{ width: page.width, height: page.height, transform: `scale(${zoom})`, transformOrigin: "top left", backgroundColor: page.background, backgroundImage: page.backgroundImage ? `url(${page.backgroundImage})` : undefined }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => void dropImageOnPage(event)} onPointerDown={(event) => { if (event.target === event.currentTarget) setSelectedIds([]); }}>
              {page.elements.map((element) => <div key={element.id} className={`${styles.pageElement} ${selectedIds.includes(element.id) ? styles.elementSelected : ""} ${element.locked ? styles.elementLocked : ""}`} style={elementStyle(element)} onPointerDown={(event) => { if (event.target !== event.currentTarget && (event.target as HTMLElement).isContentEditable) { setSelectedIds([element.id]); return; } startDrag(event, element); }} onPointerMove={moveDrag} onPointerUp={endDrag} onDoubleClick={(event) => { if (element.type === "text" || element.type === "pageNumber") { event.stopPropagation(); setSelectedIds([element.id]); textEditSnapshotRef.current = projectRef.current ? clone(projectRef.current) : null; setEditingId(element.id); const textEditor = event.currentTarget.querySelector(`.${styles.canvasText}`) as HTMLElement | null; requestAnimationFrame(() => textEditor?.focus()); } }}>
                {element.type === "image" && element.src ? <Image className={styles.canvasImage} src={element.src} alt="" fill unoptimized sizes="(max-width: 760px) 50vw, 40vw" draggable={false} style={{ objectFit: element.fit ?? "contain", borderRadius: `${element.radius ?? 0}px` }} /> : null}
                {element.type === "shape" ? <span className={element.shape === "circle" ? styles.canvasCircle : styles.canvasShape} /> : null}
                {element.type === "line" ? <span className={styles.canvasLine} /> : null}
                {(element.type === "text" || element.type === "pageNumber") && <div className={styles.canvasText} contentEditable={editingId === element.id} suppressContentEditableWarning onBlur={(event) => { const text = event.currentTarget.innerText; const current = projectRef.current; if (current) { const now = Date.now(); const saved = { ...current, pages: current.pages.map((target) => target.id !== page.id ? target : { ...target, elements: target.elements.map((item) => item.id === element.id ? { ...item, text } : item) }), updatedAt: now, expiresAt: now + 30 * 24 * 60 * 60 * 1000 }; projectRef.current = saved; setProject(saved); } if (textEditSnapshotRef.current) { historyRef.current.push(textEditSnapshotRef.current); if (historyRef.current.length > 50) historyRef.current.shift(); redoRef.current = []; textEditSnapshotRef.current = null; syncHistoryButtons(); } setEditingId(null); }}>{element.type === "pageNumber" ? String((project.pages.findIndex((item) => item.id === page.id) ?? 0) + 1) : element.text}</div>}
                {selectedIds.includes(element.id) && <><button className={`${styles.resizeHandle} ${styles.nw}`} aria-label="Resize top left" onPointerDown={(event) => startDrag(event, element, "nw")} /><button className={`${styles.resizeHandle} ${styles.ne}`} aria-label="Resize top right" onPointerDown={(event) => startDrag(event, element, "ne")} /><button className={`${styles.resizeHandle} ${styles.sw}`} aria-label="Resize bottom left" onPointerDown={(event) => startDrag(event, element, "sw")} /><button className={`${styles.resizeHandle} ${styles.se}`} aria-label="Resize bottom right" onPointerDown={(event) => startDrag(event, element, "se")} /><button className={styles.dragGrip} title="Drag to move" onPointerDown={(event) => startDrag(event, element, "move")}><Grip size={12} /></button></>}
              </div>)}
            </div>
          </div>}
          <div className={styles.stageBottom}><span>Drag objects to position · double-click text to edit</span><div><button onClick={() => setZoom((value) => Math.max(.22, value - .08))}><ZoomOut size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom((value) => Math.min(1.3, value + .08))}><ZoomIn size={14} /></button></div></div>
        </section>

        <aside className={`${styles.rightPanel} ${mobilePropsOpen ? styles.mobilePropertiesOpen : ""}`}>
          <div className={styles.propertiesHeading}><strong>{single ? single.type === "image" ? "Image properties" : single.type === "shape" ? "Shape properties" : "Text properties" : selected.length > 1 ? `${selected.length} selected` : "Page settings"}</strong><button className={styles.closeProperties} onClick={() => setMobilePropsOpen(false)} aria-label="Close properties"><X size={15} /></button></div>
          {selected.length > 1 && <><div className={styles.propertyGroup}><label>Arrange selection</label><div className={styles.propertyButtonGrid}><button onClick={() => alignSelected("left")} title="Align left"><AlignLeft size={15} /></button><button onClick={() => alignSelected("center")} title="Align center"><AlignCenter size={15} /></button><button onClick={() => alignSelected("right")} title="Align right"><AlignRight size={15} /></button><button onClick={() => groupSelected(true)} title="Group"><Group size={15} /></button><button onClick={() => groupSelected(false)} title="Ungroup"><Ungroup size={15} /></button></div></div><div className={styles.propertyGroup}><label>Layer</label><div className={styles.propertyButtonGrid}><button onClick={() => layerSelected(true)} title="Bring forward"><ArrowUp size={15} /></button><button onClick={() => layerSelected(false)} title="Send backward"><ArrowDown size={15} /></button><button onClick={copySelected} title="Copy"><Copy size={15} /></button><button onClick={deleteSelected} title="Delete"><Trash2 size={15} /></button></div></div></>}
          {single && (single.type === "text" || single.type === "pageNumber") && <>
            <div className={styles.propertyGroup}><label>Typography</label><select value={single.fontFamily ?? "Arial"} onChange={(event) => updateElement(single.id, { fontFamily: event.target.value })}>{fonts.map((font) => <option key={font}>{font}</option>)}</select><div className={styles.twoFields}><label>Font size<input type="number" min={6} max={160} value={single.fontSize ?? 14} onChange={(event) => updateElement(single.id, { fontSize: Math.max(6, Number(event.target.value)) })} /></label><label>Weight<select value={single.bold ? "bold" : "regular"} onChange={(event) => updateElement(single.id, { bold: event.target.value === "bold" })}><option value="regular">Regular</option><option value="bold">Bold</option></select></label></div>
              <div className={styles.formatRow}><button className={single.bold ? styles.formatActive : ""} onClick={() => updateElement(single.id, { bold: !single.bold })} aria-label="Bold">B</button><button className={single.italic ? styles.formatActive : ""} onClick={() => updateElement(single.id, { italic: !single.italic })} aria-label="Italic"><i>I</i></button><button className={single.underline ? styles.formatActive : ""} onClick={() => updateElement(single.id, { underline: !single.underline })} aria-label="Underline"><u>U</u></button><button className={single.align === "left" || !single.align ? styles.formatActive : ""} onClick={() => updateElement(single.id, { align: "left" })} aria-label="Align left"><AlignLeft size={15} /></button><button className={single.align === "center" ? styles.formatActive : ""} onClick={() => updateElement(single.id, { align: "center" })} aria-label="Align center"><AlignCenter size={15} /></button><button className={single.align === "right" ? styles.formatActive : ""} onClick={() => updateElement(single.id, { align: "right" })} aria-label="Align right"><AlignRight size={15} /></button></div>
              <div className={styles.colorFields}><label>Text color<input type="color" value={single.color ?? "#242424"} onChange={(event) => updateElement(single.id, { color: event.target.value })} /></label><label>Text background<input type="color" value={single.background ?? "#ffffff"} onChange={(event) => updateElement(single.id, { background: event.target.value })} /><button onClick={() => updateElement(single.id, { background: undefined })}>Clear</button></label></div>
            </div>
            <div className={styles.propertyGroup}><label>Position & size <small>percent of page</small></label><div className={styles.positionGrid}><Field label="X" value={single.x} onChange={(value) => updateElement(single.id, { x: value })} /><Field label="Y" value={single.y} onChange={(value) => updateElement(single.id, { y: value })} /><Field label="W" value={single.w} onChange={(value) => updateElement(single.id, { w: value })} /><Field label="H" value={single.h} onChange={(value) => updateElement(single.id, { h: value })} /></div><label>Rotation<input type="number" min={-180} max={180} value={single.rotate ?? 0} onChange={(event) => updateElement(single.id, { rotate: Number(event.target.value) })} /></label></div>
          </>}
          {single?.type === "image" && <>
            <div className={styles.imagePropertyPreview}>{single.src && <Image src={single.src} alt="Selected upload" fill unoptimized sizes="200px" />}</div>
            <div className={styles.propertyGroup}><label>Image</label><button className={styles.widePropertyButton} onClick={() => replaceImageRef.current?.click()}><ImagePlus size={14} /> Replace image</button><label>Fit<select value={single.fit ?? "contain"} onChange={(event) => updateElement(single.id, { fit: event.target.value as "contain" | "cover" })}><option value="contain">Contain</option><option value="cover">Cover</option></select></label><label>Opacity<input type="range" min={.1} max={1} step={.05} value={single.opacity ?? 1} onChange={(event) => updateElement(single.id, { opacity: Number(event.target.value) })} /></label><label>Corner radius<input type="range" min={0} max={48} value={single.radius ?? 0} onChange={(event) => updateElement(single.id, { radius: Number(event.target.value) })} /></label></div>
            <div className={styles.propertyGroup}><label>Position & size <small>percent of page</small></label><div className={styles.positionGrid}><Field label="X" value={single.x} onChange={(value) => updateElement(single.id, { x: value })} /><Field label="Y" value={single.y} onChange={(value) => updateElement(single.id, { y: value })} /><Field label="W" value={single.w} onChange={(value) => updateElement(single.id, { w: value })} /><Field label="H" value={single.h} onChange={(value) => updateElement(single.id, { h: value })} /></div><label>Rotation<input type="number" min={-180} max={180} value={single.rotate ?? 0} onChange={(event) => updateElement(single.id, { rotate: Number(event.target.value) })} /></label></div>
          </>}
          {single?.type === "shape" && <div className={styles.propertyGroup}><label>Appearance</label><label>Shape<select value={single.shape ?? "rectangle"} onChange={(event) => updateElement(single.id, { shape: event.target.value as "rectangle" | "circle" })}><option value="rectangle">Rectangle</option><option value="circle">Circle</option></select></label><label>Fill color<input type="color" value={single.background ?? "#e9b7ce"} onChange={(event) => updateElement(single.id, { background: event.target.value })} /></label><div className={styles.positionGrid}><Field label="X" value={single.x} onChange={(value) => updateElement(single.id, { x: value })} /><Field label="Y" value={single.y} onChange={(value) => updateElement(single.id, { y: value })} /><Field label="W" value={single.w} onChange={(value) => updateElement(single.id, { w: value })} /><Field label="H" value={single.h} onChange={(value) => updateElement(single.id, { h: value })} /></div></div>}
          {single && <div className={styles.propertyGroup}><label>Object</label><div className={styles.propertyButtonGrid}><button onClick={() => updateElement(single.id, { locked: !single.locked })} title={single.locked ? "Unlock" : "Lock"}>{single.locked ? <Lock size={15} /> : <Unlock size={15} />}</button><button onClick={() => layerSelected(true)} title="Bring forward"><ArrowUp size={15} /></button><button onClick={() => layerSelected(false)} title="Send backward"><ArrowDown size={15} /></button><button onClick={duplicateSelected} title="Duplicate"><Copy size={15} /></button><button onClick={deleteSelected} title="Delete"><Trash2 size={15} /></button></div></div>}
          {!single && selected.length === 0 && page && <>
            <div className={styles.propertyGroup}><label>Page</label><label>Page title<input value={page.title} maxLength={100} onChange={(event) => editPageTitle(event.target.value)} /></label><label>Background color<input type="color" value={page.background} onChange={(event) => updatePage((current) => ({ ...current, background: event.target.value }))} /></label><button className={styles.widePropertyButton} onClick={() => backgroundImageRef.current?.click()}><ImagePlus size={14} /> Add background image</button><button className={styles.textAction} onClick={() => updatePage((current) => ({ ...current, backgroundImage: undefined, backgroundAssetId: undefined }))}>Remove background image</button></div>
            <div className={styles.propertyGroup}><label>Page dimensions <small>points</small></label><div className={styles.positionGrid}><Field label="Width" value={page.width} onChange={(value) => updatePage((current) => ({ ...current, width: Math.max(144, value) }))} /><Field label="Height" value={page.height} onChange={(value) => updatePage((current) => ({ ...current, height: Math.max(144, value) }))} /></div><button className={styles.textAction} onClick={() => { if (!project) return; const width = page.height; const height = page.width; updatePage((current) => ({ ...current, width, height })); }}>Rotate page orientation</button><button className={styles.textAction} onClick={() => { if (!project) return; updatePage((current) => ({ ...current, elements: [...current.elements, { id: newId(), type: "text", x: 7, y: 3, w: 86, h: 4, text: project.title, fontSize: 9, color: "#777777" }, { id: newId(), type: "pageNumber", x: 46, y: 95, w: 8, h: 3, text: "1", fontSize: 9, color: "#777777", align: "center" }] })); }}>Add header and page number</button></div>
            <div className={styles.pageInfo}><span>Page {project.pages.findIndex((item) => item.id === page.id) + 1} of {project.pages.length}</span><span>{page.kind === "cover" ? "Front cover" : page.kind === "backCover" ? "Back cover" : page.kind === "chapter" ? "Chapter divider" : "Content page"}</span><button onClick={() => { const nextKind = page.kind === "cover" ? "content" : "cover"; updatePage((current) => ({ ...current, kind: nextKind })); }}>Toggle cover type</button></div>
          </>}
          <input ref={replaceImageRef} className={styles.hiddenInput} type="file" accept="image/*" onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file && single?.type === "image" && file.size <= 12 * 1024 * 1024) updateElement(single.id, { src: await fileToDataUrl(file) }); }} />
          <div className={styles.rightFooter}><button onClick={() => { setActivePageId(project.pages[0].id); setSelectedIds([]); }}>Go to cover <ChevronRight size={13} /></button></div>
        </aside>
      </div>

      <input ref={importImageRef} className={styles.hiddenInput} type="file" accept="image/*" multiple onChange={(event) => void addImageFiles(event)} />
      <input ref={backgroundImageRef} className={styles.hiddenInput} type="file" accept="image/*" onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file && page && file.size <= 12 * 1024 * 1024) { const src = await fileToDataUrl(file); updatePage((current) => ({ ...current, backgroundImage: src })); } else if (file) setSavedMessage("Choose an image smaller than 12 MB."); }} />

      {savedMessage && <div className={styles.toast} role="status">{savedMessage}<button onClick={() => setSavedMessage("")} aria-label="Dismiss"><X size={14} /></button></div>}
      {preview && <div className={styles.previewOverlay} role="dialog" aria-modal="true" aria-label="Ebook preview"><div className={styles.previewToolbar}><button onClick={() => setPreview(false)}><X size={16} /><span>Close preview</span></button><strong>{project.title}</strong><div><button className={spread ? styles.previewModeActive : ""} onClick={() => setSpread((value) => !value)}>Two-page spread</button><button className={mobilePreview ? styles.previewModeActive : ""} onClick={() => setMobilePreview((value) => !value)}>Mobile preview</button><button onClick={() => { if (previewRef.current?.requestFullscreen) void previewRef.current.requestFullscreen(); }}><Maximize size={14} /> Full screen</button></div></div><div className={`${styles.previewPages} ${spread ? styles.previewSpread : ""} ${mobilePreview ? styles.previewMobile : ""}`} ref={previewRef}>{previewPages.map((item) => <article key={item.id} className={styles.previewPage} style={{ aspectRatio: `${item.width}/${item.height}`, backgroundColor: item.background, backgroundImage: item.backgroundImage ? `url(${item.backgroundImage})` : undefined }}>{item.elements.map((element) => <div key={element.id} className={styles.previewElement} style={elementStyle(element)}>{element.type === "image" && element.src ? <Image src={element.src} alt="" fill unoptimized sizes="50vw" style={{ objectFit: element.fit ?? "contain", borderRadius: element.radius ?? 0 }} /> : element.type === "shape" ? <span style={{ display: "block", width: "100%", height: "100%", background: element.background, borderRadius: element.shape === "circle" ? "50%" : 0 }} /> : element.type === "line" ? <span style={{ display: "block", width: "100%", height: "100%", background: element.background }} /> : <span>{element.type === "pageNumber" ? String(project.pages.indexOf(item) + 1) : element.text}</span>}</div>)}</article>)}</div><div className={styles.previewNavigation}><button onClick={() => goPreview(-1)} disabled={project.pages.indexOf(page!) <= 0}><ChevronLeft size={16} /> Previous</button><span>{project.pages.indexOf(page!) + 1} / {project.pages.length}</span><button onClick={() => goPreview(spread ? 2 : 1)} disabled={project.pages.indexOf(page!) >= project.pages.length - 1}>Next <ChevronRight size={16} /></button></div></div>}
    </main>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className={styles.numericField}><span>{label}</span><input type="number" step=".5" value={Math.round(value * 10) / 10} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function SparklesIcon() { return <span aria-hidden="true" className={styles.sparkleGlyph}>✦</span>; }
