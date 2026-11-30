import { NextResponse } from "next/server";
import { consumeRateLimit, isSameOriginRequest } from "@/lib/request-guards";
import { getTransientDocument } from "@/lib/storage";
import { replacePdfTextContent, type DirectPdfRedaction, type DirectPdfTextEdit } from "@/lib/pdf-direct-edit-service";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_EDITS = 200;
const MAX_REDACTIONS = 500;
const MAX_EDIT_VALUE_LENGTH = 5000;

function isValidEdit(value: unknown): value is DirectPdfTextEdit {
  if (!value || typeof value !== "object") return false;
  const edit = value as Partial<DirectPdfTextEdit>;
  const rect = edit.rect;
  return Number.isInteger(edit.pageNumber) && Number(edit.pageNumber) > 0 &&
    typeof edit.value === "string" && edit.value.length <= MAX_EDIT_VALUE_LENGTH &&
    !!rect && [rect.x, rect.y, rect.width, rect.height].every((number) => typeof number === "number" && Number.isFinite(number)) &&
    rect.width > 0 && rect.height > 0 && rect.width < 1e7 && rect.height < 1e7 &&
    (edit.fontFamily === undefined || (typeof edit.fontFamily === "string" && edit.fontFamily.length <= 200)) &&
    (edit.sourceFontName === undefined || (typeof edit.sourceFontName === "string" && edit.sourceFontName.length <= 200)) &&
    (edit.fontSize === undefined || (typeof edit.fontSize === "number" && Number.isFinite(edit.fontSize) && edit.fontSize > 0 && edit.fontSize < 2000)) &&
    (edit.fontWeight === undefined || (typeof edit.fontWeight === "number" && Number.isFinite(edit.fontWeight))) &&
    (edit.fontItalic === undefined || typeof edit.fontItalic === "boolean") &&
    (edit.manual === undefined || typeof edit.manual === "boolean") &&
    (edit.rotation === undefined || (typeof edit.rotation === "number" && Number.isFinite(edit.rotation))) &&
    (edit.textColor === undefined || (typeof edit.textColor === "string" && edit.textColor.length <= 64)) &&
    (edit.backgroundColor === undefined || (typeof edit.backgroundColor === "string" && edit.backgroundColor.length <= 64));
}

function isValidRedaction(value: unknown): value is DirectPdfRedaction {
  if (!value || typeof value !== "object") return false;
  const redaction = value as Partial<DirectPdfRedaction>;
  const rect = redaction.rect;
  return Number.isInteger(redaction.pageNumber) && Number(redaction.pageNumber) > 0 &&
    typeof redaction.fillColor === "string" && redaction.fillColor.length <= 64 &&
    !!rect && [rect.x, rect.y, rect.width, rect.height].every((number) => typeof number === "number" && Number.isFinite(number)) &&
    rect.width > 0 && rect.height > 0 && rect.width < 1e7 && rect.height < 1e7;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "This document request was rejected." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const rateLimit = consumeRateLimit("pdf-direct-edit", 15, 60 * 60 * 1000);
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many PDF edit exports. Please wait and try again." }, {
      status: 429,
      headers: { "Retry-After": String(rateLimit.retryAfterSeconds), "Cache-Control": "no-store" },
    });
  }

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const document = getTransientDocument(id);
  if (!document) return NextResponse.json({ error: "Document not found or temporary session expired. Please upload the PDF again." }, { status: 404 });
  if (document.original.byteLength > MAX_PDF_BYTES) {
    return NextResponse.json({ error: "PDFs must be 100 MB or smaller for direct text editing." }, { status: 413 });
  }

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > 2 * 1024 * 1024) return NextResponse.json({ error: "The PDF edit request is too large." }, { status: 413 });
    const body = await request.json() as { edits?: unknown; redactions?: unknown; sourceMode?: unknown };
    if (!Array.isArray(body.edits) || body.edits.length > MAX_EDITS || !body.edits.every(isValidEdit) ||
      !Array.isArray(body.redactions) || body.redactions.length > MAX_REDACTIONS || !body.redactions.every(isValidRedaction) ||
      body.edits.length === 0 && body.redactions.length === 0) {
      return NextResponse.json({ error: `Submit up to ${MAX_EDITS} valid text edits and ${MAX_REDACTIONS} valid erase or redact areas.` }, { status: 400 });
    }
    let sourceBytes = document.original;
    if (body.sourceMode === "clean") {
      if (!document.clean || document.status.status !== "completed") {
        return NextResponse.json({ error: "The cleaned PDF is not ready for editing yet." }, { status: 409, headers: { "Cache-Control": "no-store" } });
      }
      sourceBytes = document.clean;
    } else if (body.sourceMode !== undefined && body.sourceMode !== "original") {
      return NextResponse.json({ error: "Invalid PDF source mode." }, { status: 400 });
    }
    if (sourceBytes.byteLength > MAX_PDF_BYTES) {
      return NextResponse.json({ error: "The selected PDF exceeds the 100 MB direct editing limit." }, { status: 413 });
    }
    const result = await replacePdfTextContent(sourceBytes, body.edits, body.redactions);
    return new Response(new Uint8Array(result.bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="edited.pdf"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-YourPDF-Fallback-Font": result.usedFallbackFont ? "true" : "false",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The PDF text edits could not be exported.";
    return NextResponse.json({ error: message }, { status: 422, headers: { "Cache-Control": "no-store" } });
  }
}
