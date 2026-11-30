export type EbookElementType = "text" | "image" | "shape" | "line" | "pageNumber";
export type EbookPageKind = "cover" | "content" | "chapter" | "backCover";

export type EbookElement = {
  id: string;
  type: EbookElementType;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  src?: string;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  background?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: "left" | "center" | "right";
  rotate?: number;
  opacity?: number;
  radius?: number;
  shape?: "rectangle" | "circle";
  fit?: "contain" | "cover";
  locked?: boolean;
  groupId?: string;
  assetId?: string;
};

export type EbookPage = {
  id: string;
  kind: EbookPageKind;
  title: string;
  width: number;
  height: number;
  background: string;
  backgroundImage?: string;
  thumbnailImage?: string;
  backgroundAssetId?: string;
  elements: EbookElement[];
};

export type EbookProject = {
  id: string;
  title: string;
  pageSize: string;
  width: number;
  height: number;
  pages: EbookPage[];
  assets?: { id: string; name: string; src: string }[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

export type EbookProjectVersion = {
  id: string;
  projectId: string;
  title: string;
  pageSize: string;
  width: number;
  height: number;
  pages: EbookPage[];
  savedAt: number;
};

export const CREATOR_DB = "yourpdf-ebook-projects";
export const CREATOR_STORE = "projects";
export const PROJECT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PROJECT_PAGES = 100;
export const MAX_PROJECT_BYTES = 45 * 1024 * 1024;

export function newId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function openCreatorDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CREATOR_DB, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(CREATOR_STORE)) {
        request.result.createObjectStore(CREATOR_STORE, { keyPath: "id" });
      }
      if (!request.result.objectStoreNames.contains("versions")) {
        request.result.createObjectStore("versions", { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local project storage."));
  });
}

export async function listProjects() {
  const db = await openCreatorDb();
  return new Promise<EbookProject[]>((resolve, reject) => {
    const tx = db.transaction([CREATOR_STORE, "versions"], "readwrite");
    const store = tx.objectStore(CREATOR_STORE);
    const versionStore = tx.objectStore("versions");
    const request = store.getAll();
    request.onsuccess = () => {
      const now = Date.now();
      const projects = (request.result as EbookProject[]).filter((project) => {
        if (project.expiresAt > now) return true;
        store.delete(project.id);
        const versionRequest = versionStore.getAll();
        versionRequest.onsuccess = () => { for (const version of versionRequest.result as EbookProjectVersion[]) if (version.projectId === project.id) versionStore.delete(version.id); };
        return false;
      }).sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(projects);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not load saved projects."));
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error ?? new Error("Could not load saved projects."));
  });
}

export async function getProject(id: string) {
  const db = await openCreatorDb();
  return new Promise<EbookProject | null>((resolve, reject) => {
    const tx = db.transaction(CREATOR_STORE, "readonly");
    const request = tx.objectStore(CREATOR_STORE).get(id);
    request.onsuccess = () => resolve((request.result as EbookProject | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Could not open this project."));
    tx.oncomplete = () => db.close();
  });
}

export async function saveProject(project: EbookProject) {
  const serializedBytes = new Blob([JSON.stringify(project)]).size;
  if (serializedBytes > MAX_PROJECT_BYTES) {
    throw new Error("This project is too large for guest storage. Remove a few large images and try again.");
  }
  const db = await openCreatorDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CREATOR_STORE, "readwrite");
    tx.objectStore(CREATOR_STORE).put(project);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not save this project.")); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("Project save was interrupted.")); };
  });
}

export async function deleteProject(id: string) {
  const db = await openCreatorDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction([CREATOR_STORE, "versions"], "readwrite");
    tx.objectStore(CREATOR_STORE).delete(id);
    const versions = tx.objectStore("versions");
    const request = versions.getAll();
    request.onsuccess = () => { for (const version of request.result as EbookProjectVersion[]) if (version.projectId === id) versions.delete(version.id); };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not delete this project.")); };
  });
}

export async function listProjectVersions(projectId: string) {
  const db = await openCreatorDb();
  return new Promise<EbookProjectVersion[]>((resolve, reject) => {
    const tx = db.transaction("versions", "readonly");
    const request = tx.objectStore("versions").getAll();
    request.onsuccess = () => resolve((request.result as EbookProjectVersion[]).filter((version) => version.projectId === projectId).sort((a, b) => b.savedAt - a.savedAt));
    request.onerror = () => reject(request.error ?? new Error("Could not load project versions."));
    tx.oncomplete = () => db.close();
  });
}

export async function saveProjectVersion(project: EbookProject) {
  const updated = structuredClone(project);
  updated.assets ??= [];
  const assetsBySource = new Map(updated.assets.map((asset) => [asset.src, asset]));
  const getAssetId = (src: string, name: string) => {
    let asset = assetsBySource.get(src);
    if (!asset) {
      asset = { id: newId(), name, src };
      updated.assets!.push(asset);
      assetsBySource.set(src, asset);
    }
    return asset.id;
  };
  const versionPages = updated.pages.map((page) => {
    const backgroundAssetId = page.backgroundImage ? getAssetId(page.backgroundImage, `${page.title} background`) : page.backgroundAssetId;
    const elements = page.elements.map((element) => element.src ? { ...element, assetId: getAssetId(element.src, `Image on ${page.title}`), src: undefined } : { ...element, src: undefined });
    return { ...page, elements, backgroundImage: undefined, backgroundAssetId };
  });
  await saveProject(updated);
  const version: EbookProjectVersion = { id: newId(), projectId: updated.id, title: updated.title, pageSize: updated.pageSize, width: updated.width, height: updated.height, pages: versionPages, savedAt: Date.now() };
  const existing = await listProjectVersions(updated.id);
  const db = await openCreatorDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("versions", "readwrite");
    const store = tx.objectStore("versions");
    for (const oldVersion of existing.slice(4)) store.delete(oldVersion.id);
    store.put(version);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not save this project version.")); };
  });
  return { project: updated, version };
}

export async function restoreProjectVersion(projectId: string, versionId: string) {
  const [project, versions] = await Promise.all([getProject(projectId), listProjectVersions(projectId)]);
  const version = versions.find((item) => item.id === versionId);
  if (!project || !version) throw new Error("That saved version is no longer available.");
  const assetSources = new Map((project.assets ?? []).map((asset) => [asset.id, asset.src]));
  const now = Date.now();
  const restored: EbookProject = {
    ...project, title: version.title, pageSize: version.pageSize, width: version.width, height: version.height,
    pages: version.pages.map((page) => ({
      ...page,
      backgroundImage: page.backgroundAssetId ? assetSources.get(page.backgroundAssetId) : undefined,
      elements: page.elements.map((element) => ({ ...element, src: element.assetId ? assetSources.get(element.assetId) : undefined, assetId: undefined })),
    })),
    updatedAt: now, expiresAt: now + PROJECT_TTL_MS,
  };
  await saveProject(restored);
  return restored;
}

export function makePage(width: number, height: number, kind: EbookPageKind = "content"): EbookPage {
  const page: EbookPage = {
    id: newId(), kind, title: kind === "cover" ? "Front cover" : kind === "backCover" ? "Back cover" : kind === "chapter" ? "New chapter" : "New page",
    width, height, background: "#ffffff", elements: [],
  };
  if (kind === "cover") {
    page.elements = [
      { id: newId(), type: "text", x: 9, y: 30, w: 82, h: 12, text: "Your ebook title", fontFamily: "Georgia", fontSize: 34, color: "#171717", bold: true, align: "center" },
      { id: newId(), type: "text", x: 18, y: 45, w: 64, h: 6, text: "A thoughtful subtitle goes here", fontFamily: "Arial", fontSize: 15, color: "#666666", align: "center" },
      { id: newId(), type: "text", x: 20, y: 82, w: 60, h: 5, text: "AUTHOR NAME", fontFamily: "Arial", fontSize: 12, color: "#333333", bold: true, align: "center" },
    ];
  } else if (kind === "chapter") {
    page.background = "#faf8f5";
    page.elements = [
      { id: newId(), type: "text", x: 10, y: 34, w: 80, h: 5, text: "CHAPTER 01", fontFamily: "Arial", fontSize: 12, color: "#777777", bold: true, align: "center" },
      { id: newId(), type: "text", x: 10, y: 41, w: 80, h: 13, text: "Chapter title", fontFamily: "Georgia", fontSize: 32, color: "#171717", bold: true, align: "center" },
      { id: newId(), type: "line", x: 42, y: 59, w: 16, h: 0.3, background: "#e65d9e" },
    ];
  } else if (kind === "backCover") {
    page.background = "#faf8f5";
    page.elements = [
      { id: newId(), type: "text", x: 11, y: 20, w: 78, h: 20, text: "About this book", fontFamily: "Georgia", fontSize: 26, color: "#171717", bold: true },
      { id: newId(), type: "text", x: 11, y: 43, w: 78, h: 27, text: "Write a short description that invites readers into your book.", fontFamily: "Arial", fontSize: 14, color: "#555555" },
      { id: newId(), type: "text", x: 11, y: 82, w: 78, h: 5, text: "YOUR NAME", fontFamily: "Arial", fontSize: 11, color: "#333333", bold: true },
    ];
  }
  return page;
}

export function makeProject(pageSize = "A4", custom?: { width: number; height: number }): EbookProject {
  const dimensions: Record<string, [number, number]> = {
    A4: [595.28, 841.89], A5: [419.53, 595.28], "US Letter": [612, 792], Square: [720, 720],
  };
  const [width, height] = custom ? [(custom.width / 25.4) * 72, (custom.height / 25.4) * 72] : dimensions[pageSize] ?? dimensions.A4;
  const now = Date.now();
  return {
    id: newId(), title: "Untitled ebook", pageSize, width, height,
    pages: [makePage(width, height, "cover"), makePage(width, height, "content")],
    createdAt: now, updatedAt: now, expiresAt: now + PROJECT_TTL_MS,
  };
}
