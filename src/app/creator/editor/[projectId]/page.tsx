import type { Metadata } from "next";
import { Suspense } from "react";
import { CreatorEditor } from "../creator-editor";

export const metadata: Metadata = {
  title: "Ebook Editor | YourPDF",
};

async function CreatorEditorFromParams({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <CreatorEditor projectId={projectId} />;
}

export default function CreatorEditorPage({ params }: { params: Promise<{ projectId: string }> }) {
  return <Suspense fallback={<main style={{ display: "grid", minHeight: "100svh", placeItems: "center", background: "#f4f5f6", color: "#747a80", fontFamily: "Arial, sans-serif", fontSize: 12 }}>Opening your ebook…</main>}><CreatorEditorFromParams params={params} /></Suspense>;
}
