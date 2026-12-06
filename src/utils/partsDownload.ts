import JSZip from 'jszip';
import { CodebasePart } from '../types';
import {
  downloadBlob,
  downloadFile,
  ExportPartMeta,
  generateConsolidatedJson,
  generateConsolidatedMarkdown,
  generateConsolidatedTxt,
} from './formatter';
import { generateDocxDocument } from './docxExport';
import { formatBytes } from './fileScanner';

export type ExportFormat = 'txt' | 'md' | 'json' | 'docx';

function padPartNum(num: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return String(num).padStart(width, '0');
}

export function getPartMeta(part: CodebasePart): ExportPartMeta {
  return {
    partNumber: part.partNumber,
    totalParts: part.totalParts,
    boundaryReason: part.splitBoundaryReason,
  };
}

export function formatPartAsString(
  part: CodebasePart,
  format: 'txt' | 'md' | 'json'
): string {
  const meta = part.totalParts > 1 ? getPartMeta(part) : undefined;
  if (format === 'md') {
    return generateConsolidatedMarkdown(part.files, part.stats, part.tree, meta);
  }
  if (format === 'json') {
    return generateConsolidatedJson(part.files, part.stats, part.tree, meta);
  }
  return generateConsolidatedTxt(part.files, part.stats, part.tree, meta);
}

export async function downloadSinglePart(
  part: CodebasePart,
  format: ExportFormat
): Promise<void> {
  const timestamp = new Date().toISOString().slice(0, 10);
  const suffix =
    part.totalParts > 1
      ? `-part-${padPartNum(part.partNumber, part.totalParts)}-of-${padPartNum(part.totalParts, part.totalParts)}`
      : '';
  const filename = `codebase${suffix}-${timestamp}.${format}`;

  if (format === 'docx') {
    const meta = part.totalParts > 1 ? getPartMeta(part) : undefined;
    const blob = await generateDocxDocument(part.files, part.stats, part.tree, meta);
    downloadBlob(blob, filename);
    return;
  }

  const mimeMap = {
    txt: 'text/plain;charset=utf-8',
    md: 'text/markdown;charset=utf-8',
    json: 'application/json;charset=utf-8',
  };
  const content = formatPartAsString(part, format);
  downloadFile(content, filename, mimeMap[format]);
}

function buildPartsIndexManifest(parts: CodebasePart[], format: ExportFormat): string {
  const sep = '='.repeat(80);
  let text = `${sep}\n`;
  text += `INTEGER — SPLIT CODEBASE PARTS MANIFEST (${parts.length} PARTS, FORMAT: .${format.toUpperCase()})\n`;
  text += `Generated: ${new Date().toISOString()}\n`;
  text += `${sep}\n\n`;

  for (const part of parts) {
    const pStr = padPartNum(part.partNumber, part.totalParts);
    const tStr = padPartNum(part.totalParts, part.totalParts);
    text += `Part ${pStr}/${tStr}: codebase-part-${pStr}-of-${tStr}.${format}\n`;
    text += `  Characters: ~${part.charCount.toLocaleString()} (content: ${part.rawContentCharCount.toLocaleString()})\n`;
    text += `  Files: ${part.files.length} | Lines: ${part.stats.totalLines.toLocaleString()} | Size: ${formatBytes(part.stats.totalBytes)}\n`;
    text += `  Range: ${part.firstPath}  →  ${part.lastPath}\n`;
    text += `  Split Boundary: ${part.splitBoundaryReason}\n`;
    text += `  Folders: ${part.foldersIncluded.join(', ')}\n\n`;
  }

  return text;
}

export async function downloadAllPartsAsZip(
  parts: CodebasePart[],
  format: ExportFormat,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  const zip = new JSZip();
  const timestamp = new Date().toISOString().slice(0, 10);

  zip.file('INDEX-PARTS-SUMMARY.txt', buildPartsIndexManifest(parts, format));

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    onProgress?.(i + 1, parts.length);

    const pStr = padPartNum(part.partNumber, part.totalParts);
    const tStr = padPartNum(part.totalParts, part.totalParts);
    const entryName = `codebase-part-${pStr}-of-${tStr}.${format}`;

    if (format === 'docx') {
      const blob = await generateDocxDocument(
        part.files,
        part.stats,
        part.tree,
        getPartMeta(part)
      );
      zip.file(entryName, blob);
    } else {
      const content = formatPartAsString(part, format);
      zip.file(entryName, content);
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(zipBlob, `codebase-${parts.length}-parts-${format}-${timestamp}.zip`);
}

export async function downloadAllPartsSeparately(
  parts: CodebasePart[],
  format: ExportFormat,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  for (let i = 0; i < parts.length; i++) {
    onProgress?.(i + 1, parts.length);
    await downloadSinglePart(parts[i], format);
    if (i < parts.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
}
