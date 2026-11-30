import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PDF_EDIT_TIMEOUT_MS = 120_000;
const PDF_EDIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;

export type DirectPdfTextEdit = {
  pageNumber: number;
  rect: { x: number; y: number; width: number; height: number };
  value: string;
  sourceFontName?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontItalic?: boolean;
  rotation?: number;
  textColor?: string;
  backgroundColor?: string;
  manual?: boolean;
};

export type DirectPdfRedaction = {
  pageNumber: number;
  rect: { x: number; y: number; width: number; height: number };
  fillColor: string;
};

type EngineResponse = { usedFallbackFont?: boolean };

export async function replacePdfTextContent(
  pdfBytes: Buffer,
  edits: DirectPdfTextEdit[],
  redactions: DirectPdfRedaction[] = [],
): Promise<{ bytes: Buffer; usedFallbackFont: boolean }> {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "yourpdf-direct-edit-"));
  const inputPath = path.join(workingDirectory, "input.pdf");
  const editsPath = path.join(workingDirectory, "edits.json");
  const outputPath = path.join(workingDirectory, "output.pdf");
  const scriptPath = path.join(process.cwd(), "scripts", "pdf_direct_text_edit.py");
  const pythonExec = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");

  try {
    await Promise.all([
      writeFile(inputPath, pdfBytes, { mode: 0o600 }),
      writeFile(editsPath, JSON.stringify({ edits, redactions }), { mode: 0o600 }),
    ]);

    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(pythonExec, [scriptPath, inputPath, editsPath, outputPath], {
        timeout: PDF_EDIT_TIMEOUT_MS,
        maxBuffer: PDF_EDIT_MAX_BUFFER_BYTES,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      }));
    } catch (error) {
      const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr || "") : "";
      const engineMessage = [...stderr.trim().split(/\r?\n/)].reverse().find((line) => line.trim()) || "";
      let detail = "The direct PDF text editor could not process this file.";
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        detail = "The direct PDF text editor is unavailable. Please redeploy the service.";
      } else if (engineMessage) {
        try {
          const parsed = JSON.parse(engineMessage) as { error?: string };
          if (parsed.error) detail = parsed.error;
        } catch {
          detail = "The direct PDF text editor failed. Please try a smaller or unprotected PDF.";
        }
      }
      throw new Error(detail);
    }

    let engineResponse: EngineResponse;
    try {
      engineResponse = JSON.parse(stdout.trim()) as EngineResponse;
    } catch {
      throw new Error("The direct PDF text editor returned an invalid result. Please retry.");
    }

    const output = await readFile(outputPath);
    if (output.byteLength < 5 || !output.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
      throw new Error("The direct PDF text editor returned an invalid PDF. Please retry.");
    }
    return { bytes: output, usedFallbackFont: engineResponse.usedFallbackFont === true };
  } finally {
    await rm(workingDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
