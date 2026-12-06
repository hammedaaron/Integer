import {
  CodebasePart,
  IngestedFile,
  SplitBoundary,
  SplitConfig,
} from '../types';
import { buildFileTree, calculateStats, estimateTokenCount } from './fileScanner';

const FILE_WRAPPER_OVERHEAD = 260;
const PART_HEADER_BASE = 460;
const TREE_CHARS_PER_ITEM = 55;

function getTopDirectory(file: IngestedFile): string {
  if (!file.directory) return '(root)';
  const slashIdx = file.directory.indexOf('/');
  return slashIdx === -1 ? file.directory : file.directory.substring(0, slashIdx);
}

/**
 * Order files in directory-grouped DFS order matching the schematic tree,
 * ensuring files in the same folder remain contiguous for clean folder-level splits.
 */
export function orderFilesByFolderTree(files: IngestedFile[]): IngestedFile[] {
  if (files.length <= 1) return [...files];
  const tree = buildFileTree(files);
  const ordered: IngestedFile[] = [];

  function walk(node: ReturnType<typeof buildFileTree>) {
    if (node.type === 'file' && node.file) {
      ordered.push(node.file);
      return;
    }
    for (const child of node.children) {
      walk(child);
    }
  }

  walk(tree);
  return ordered.length === files.length ? ordered : [...files];
}

/**
 * Estimate the formatted character count for a single file block in Consolidated TXT.
 */
export function estimateEntryChars(file: IngestedFile): number {
  return FILE_WRAPPER_OVERHEAD + file.path.length * 2 + file.content.length;
}

/**
 * Check if a line is a preferred logical code boundary (blank line or top-level declaration).
 */
function isPreferredCodeLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') return true;
  return /^(export\s|import\s|function\s|async\s+function\s|class\s|interface\s|type\s|enum\s|const\s|let\s|def\s|async\s+def\s|pub\s+fn\s|fn\s|func\s|package\s|module\s|\/\/\s*[-=]|#\s)/.test(
    line
  );
}

/**
 * Split a single text file cleanly at exact line boundaries (\n), preferring blank lines
 * or top-level code declarations inside [minBodyChars, maxBodyChars].
 * Never splits binary or image files.
 */
export function splitTextFileAtLines(
  file: IngestedFile,
  minBodyChars: number,
  maxBodyChars: number
): IngestedFile[] {
  if (file.isBinary || file.isImage) return [file];
  if (file.content.length <= maxBodyChars) return [file];

  const lines = file.content.split('\n');
  if (lines.length <= 1) {
    // Single ultra-long line (e.g. minified bundle): split only as a last resort at safe delimiter
    const chunks: IngestedFile[] = [];
    let offset = 0;
    let segIdx = 0;
    const total = file.content.length;
    const estSegments = Math.max(1, Math.ceil(total / maxBodyChars));

    while (offset < total) {
      let end = Math.min(total, offset + maxBodyChars);
      if (end < total) {
        const searchStart = Math.max(offset + minBodyChars, offset + Math.floor(maxBodyChars * 0.7));
        let foundDelim = -1;
        for (let p = end; p >= searchStart; p--) {
          const ch = file.content[p];
          if (ch === ';' || ch === '}' || ch === ',' || ch === ' ') {
            foundDelim = p + 1;
            break;
          }
        }
        if (foundDelim > offset) end = foundDelim;
      }
      const segContent = file.content.slice(offset, end);
      segIdx++;
      chunks.push({
        ...file,
        id: `${file.id}__seg_${segIdx}`,
        content: segContent,
        linesCount: 1,
        estimatedTokens: estimateTokenCount(segContent),
        size: Math.max(1, Math.round(file.size * (segContent.length / Math.max(1, total)))),
        splitSegmentLabel: `Chars ${offset + 1}–${end} (Part ${segIdx}/${estSegments})`,
      });
      offset = end;
    }
    return chunks;
  }

  const segments: { startLine: number; endLine: number; content: string }[] = [];
  let startIdx = 0;

  while (startIdx < lines.length) {
    let accChars = 0;
    let bestPreferredCut = -1;
    let lastFittingCut = -1;

    for (let i = startIdx; i < lines.length; i++) {
      const lineLen = lines[i].length + (i > startIdx ? 1 : 0);
      if (i > startIdx && accChars + lineLen > maxBodyChars) {
        break;
      }
      accChars += lineLen;
      lastFittingCut = i;

      if (accChars >= minBodyChars && i + 1 < lines.length) {
        // Prefer splitting just before a top-level declaration or right after a blank line
        if (lines[i].trim() === '' || isPreferredCodeLine(lines[i + 1])) {
          bestPreferredCut = i;
        }
      }
    }

    let cutEnd = bestPreferredCut !== -1 ? bestPreferredCut : lastFittingCut;
    if (cutEnd < startIdx) {
      cutEnd = startIdx;
    }

    const slice = lines.slice(startIdx, cutEnd + 1);
    const segContent = slice.join('\n');

    // If a single line by itself exceeded maxBodyChars, split that one line safely
    if (startIdx === cutEnd && segContent.length > maxBodyChars) {
      let off = 0;
      while (off < segContent.length) {
        const end = Math.min(segContent.length, off + maxBodyChars);
        segments.push({
          startLine: startIdx + 1,
          endLine: cutEnd + 1,
          content: segContent.slice(off, end),
        });
        off = end;
      }
    } else {
      segments.push({
        startLine: startIdx + 1,
        endLine: cutEnd + 1,
        content: segContent,
      });
    }

    startIdx = cutEnd + 1;
  }

  if (segments.length <= 1) return [file];

  const totalOrigLen = Math.max(1, file.content.length);
  return segments.map((seg, idx) => ({
    ...file,
    id: `${file.id}__seg_${idx + 1}`,
    content: seg.content,
    linesCount: seg.endLine - seg.startLine + 1,
    estimatedTokens: estimateTokenCount(seg.content),
    size: Math.max(1, Math.round(file.size * (seg.content.length / totalOrigLen))),
    splitSegmentLabel: `Lines ${seg.startLine.toLocaleString()}–${seg.endLine.toLocaleString()} (Segment ${idx + 1}/${segments.length})`,
  }));
}

/**
 * Split one file into 2 segments as close to `firstPartMaxBodyChars` as possible at an exact line break.
 * Returns null if the file cannot be cleanly split into 2 line segments.
 */
function splitFileOnceAtLine(
  file: IngestedFile,
  firstPartMinBodyChars: number,
  firstPartMaxBodyChars: number
): [IngestedFile, IngestedFile] | null {
  if (file.isBinary || file.isImage) return null;
  const lines = file.content.split('\n');
  if (lines.length < 2) return null;

  let acc = 0;
  let bestCut = -1;
  let lastValid = -1;

  for (let i = 0; i < lines.length - 1; i++) {
    const lineLen = lines[i].length + (i > 0 ? 1 : 0);
    if (i > 0 && acc + lineLen > firstPartMaxBodyChars) break;
    acc += lineLen;
    lastValid = i;
    if (acc >= firstPartMinBodyChars && (lines[i].trim() === '' || isPreferredCodeLine(lines[i + 1]))) {
      bestCut = i;
    }
  }

  const cutIdx = bestCut !== -1 ? bestCut : lastValid;
  if (cutIdx < 0 || cutIdx >= lines.length - 1) return null;

  const firstContent = lines.slice(0, cutIdx + 1).join('\n');
  const secondContent = lines.slice(cutIdx + 1).join('\n');
  const totalOrigLen = Math.max(1, file.content.length);

  // Preserve original line numbering offset if this file was already a segment
  let baseStartLine = 1;
  const match = file.splitSegmentLabel?.match(/^Lines\s([\d,]+)/);
  if (match) {
    baseStartLine = parseInt(match[1].replace(/,/g, ''), 10) || 1;
  }

  const firstLines = cutIdx + 1;
  const secondLines = lines.length - firstLines;

  const firstSeg: IngestedFile = {
    ...file,
    id: `${file.id}__a`,
    content: firstContent,
    linesCount: firstLines,
    estimatedTokens: estimateTokenCount(firstContent),
    size: Math.max(1, Math.round(file.size * (firstContent.length / totalOrigLen))),
    splitSegmentLabel: `Lines ${baseStartLine.toLocaleString()}–${(baseStartLine + firstLines - 1).toLocaleString()}`,
  };

  const secondSeg: IngestedFile = {
    ...file,
    id: `${file.id}__b`,
    content: secondContent,
    linesCount: secondLines,
    estimatedTokens: estimateTokenCount(secondContent),
    size: Math.max(1, Math.round(file.size * (secondContent.length / totalOrigLen))),
    splitSegmentLabel: `Lines ${(baseStartLine + firstLines).toLocaleString()}–${(baseStartLine + lines.length - 1).toLocaleString()}`,
  };

  return [firstSeg, secondSeg];
}

function describeBoundary(curr: IngestedFile, next?: IngestedFile): string {
  if (!next) return 'End of codebase';
  if (curr.path === next.path) {
    return `Exact line break inside ${curr.path}`;
  }
  const currTop = getTopDirectory(curr);
  const nextTop = getTopDirectory(next);
  if (currTop !== nextTop) {
    return `Folder division (${currTop}/ → ${nextTop}/)`;
  }
  if (curr.directory !== next.directory) {
    return `Subfolder division (${curr.directory || '(root)'} → ${next.directory || '(root)'})`;
  }
  return `File division (after ${curr.name})`;
}

function getBoundaryLevel(curr: IngestedFile, next?: IngestedFile): number {
  if (!next) return 4;
  if (curr.path === next.path) return 0; // Line segment
  if (getTopDirectory(curr) !== getTopDirectory(next)) return 3; // Top-level folder boundary
  if (curr.directory !== next.directory) return 2; // Immediate folder boundary
  return 1; // Whole file boundary
}

function finalizeParts(
  groups: { files: IngestedFile[]; boundaryReason: string; exceedsMaxRange?: boolean }[]
): CodebasePart[] {
  const totalParts = groups.length;

  return groups.map((group, idx) => {
    const partFiles = group.files;
    const stats = calculateStats(partFiles);
    const tree = buildFileTree(partFiles);

    let rawContentCharCount = 0;
    let formattedEntriesChars = 0;
    const folderSet = new Set<string>();

    for (const f of partFiles) {
      rawContentCharCount += f.content.length;
      formattedEntriesChars += estimateEntryChars(f);
      folderSet.add(f.directory || '(root)');
    }

    const treeEstimate = PART_HEADER_BASE + (partFiles.length + folderSet.size) * TREE_CHARS_PER_ITEM;

    return {
      partNumber: idx + 1,
      totalParts,
      files: partFiles,
      stats,
      tree,
      charCount: formattedEntriesChars + treeEstimate,
      rawContentCharCount,
      splitBoundaryReason: group.boundaryReason,
      foldersIncluded: Array.from(folderSet),
      firstPath: partFiles[0]?.path || '',
      lastPath: partFiles[partFiles.length - 1]?.path || '',
      exceedsMaxRange: group.exceedsMaxRange,
    };
  });
}

function splitIntoEqualParts(
  orderedFiles: IngestedFile[],
  partsCount: number,
  boundary: SplitBoundary
): CodebasePart[] {
  const safePartsCount = Math.max(1, Math.min(200, Math.floor(partsCount)));
  if (safePartsCount <= 1 || orderedFiles.length === 0) {
    return finalizeParts([
      { files: orderedFiles, boundaryReason: 'Complete codebase (unsplit)' },
    ]);
  }

  let items = [...orderedFiles];
  let totalWeight = items.reduce((sum, f) => sum + estimateEntryChars(f), 0);
  const idealTarget = totalWeight / safePartsCount;

  // Pre-split huge individual files if allowed so equal parts stay balanced
  if (boundary !== 'file-only') {
    const maxSingleBody = Math.max(400, Math.floor(idealTarget * 0.85) - FILE_WRAPPER_OVERHEAD);
    const minSingleBody = Math.max(200, Math.floor(maxSingleBody * 0.7));
    const expanded: IngestedFile[] = [];

    for (const f of items) {
      if (!f.isBinary && !f.isImage && estimateEntryChars(f) > idealTarget * 1.25) {
        expanded.push(...splitTextFileAtLines(f, minSingleBody, maxSingleBody));
      } else {
        expanded.push(f);
      }
    }
    items = expanded;

    // If user requested more parts than files/segments, split largest multi-line text files
    let guard = 0;
    while (items.length < safePartsCount && guard < 200) {
      guard++;
      let bestIdx = -1;
      let maxLinesLen = 0;
      for (let i = 0; i < items.length; i++) {
        const f = items[i];
        if (!f.isBinary && !f.isImage && f.linesCount >= 2 && f.content.length > maxLinesLen) {
          maxLinesLen = f.content.length;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const targetHalf = Math.max(100, Math.floor(items[bestIdx].content.length / 2));
      const res = splitFileOnceAtLine(
        items[bestIdx],
        Math.floor(targetHalf * 0.7),
        Math.ceil(targetHalf * 1.15)
      );
      if (!res) break;
      items.splice(bestIdx, 1, res[0], res[1]);
    }
  }

  const actualParts = Math.min(safePartsCount, items.length);
  if (actualParts <= 1) {
    return finalizeParts([{ files: items, boundaryReason: 'Complete codebase' }]);
  }

  const weights = items.map(estimateEntryChars);
  totalWeight = weights.reduce((a, b) => a + b, 0);

  const groups: { files: IngestedFile[]; boundaryReason: string }[] = [];
  let startIdx = 0;
  let remainingWeight = totalWeight;

  for (let p = 0; p < actualParts - 1; p++) {
    const remParts = actualParts - p;
    const ideal = remainingWeight / remParts;
    const maxEnd = items.length - remParts; // must leave at least 1 item per remaining part

    let acc = 0;
    let bestCut = startIdx;
    let bestScore = Infinity;

    for (let i = startIdx; i <= maxEnd; i++) {
      acc += weights[i];
      const distPenalty = Math.abs(acc - ideal) / Math.max(ideal, 1);

      let boundaryBonus = 0;
      if (i + 1 < items.length) {
        const lvl = getBoundaryLevel(items[i], items[i + 1]);
        if (boundary === 'smart-folder-file-line') {
          if (lvl === 3) boundaryBonus = -0.24;
          else if (lvl === 2) boundaryBonus = -0.16;
          else if (lvl === 1) boundaryBonus = -0.08;
        } else if (boundary === 'file-only') {
          if (lvl === 3) boundaryBonus = -0.18;
          else if (lvl === 2) boundaryBonus = -0.12;
          else if (lvl === 1) boundaryBonus = -0.04;
        } else {
          if (lvl === 3) boundaryBonus = -0.08;
          else if (lvl === 2) boundaryBonus = -0.05;
          else if (lvl === 1) boundaryBonus = -0.03;
        }
      }

      const score = distPenalty + boundaryBonus;
      if (score < bestScore) {
        bestScore = score;
        bestCut = i;
      }

      if (acc > ideal * 1.55 && i > startIdx) {
        break;
      }
    }

    const slice = items.slice(startIdx, bestCut + 1);
    const sliceWeight = weights.slice(startIdx, bestCut + 1).reduce((a, b) => a + b, 0);
    groups.push({
      files: slice,
      boundaryReason: describeBoundary(items[bestCut], items[bestCut + 1]),
    });

    remainingWeight -= sliceWeight;
    startIdx = bestCut + 1;
  }

  // Final part gets remaining items
  const lastSlice = items.slice(startIdx);
  groups.push({
    files: lastSlice,
    boundaryReason: 'End of codebase',
  });

  return finalizeParts(groups);
}

function splitByCharacterRange(
  orderedFiles: IngestedFile[],
  minChars: number,
  maxChars: number,
  boundary: SplitBoundary
): CodebasePart[] {
  if (orderedFiles.length === 0) return [];

  const safeMax = Math.max(1000, Math.floor(maxChars));
  const safeMin = Math.max(0, Math.min(Math.floor(minChars), safeMax));

  // First pass: split any single text file that alone exceeds safeMax (unless file-only)
  const items: IngestedFile[] = [];
  const singleFileBodyLimit = Math.max(350, safeMax - PART_HEADER_BASE - FILE_WRAPPER_OVERHEAD - 180);
  const singleFileBodyMin = Math.max(
    150,
    Math.min(singleFileBodyLimit, Math.max(150, safeMin - PART_HEADER_BASE - FILE_WRAPPER_OVERHEAD - 180))
  );

  for (const f of orderedFiles) {
    const entryLen = estimateEntryChars(f) + PART_HEADER_BASE + TREE_CHARS_PER_ITEM * 2;
    if (entryLen > safeMax && boundary !== 'file-only' && !f.isBinary && !f.isImage) {
      items.push(...splitTextFileAtLines(f, singleFileBodyMin, singleFileBodyLimit));
    } else {
      items.push(f);
    }
  }

  const groups: { files: IngestedFile[]; boundaryReason: string; exceedsMaxRange?: boolean }[] = [];
  let idx = 0;

  while (idx < items.length) {
    let accEntries = 0;
    const dirsInPart = new Set<string>();

    let bestInRangeIdx = -1;
    let bestInRangeLevel = -1;
    let lastFittingIdx = -1;
    let fittingCharsAtLast = 0;

    for (let i = idx; i < items.length; i++) {
      const f = items[i];
      dirsInPart.add(f.directory || '(root)');
      const entrySize = estimateEntryChars(f);
      const overhead = PART_HEADER_BASE + (i - idx + 1 + dirsInPart.size) * TREE_CHARS_PER_ITEM;
      const totalWithItem = accEntries + entrySize + overhead;

      if (totalWithItem > safeMax) {
        // Check if we can split this overflowing file at a line break to fill [safeMin, safeMax]
        const canLineSplit =
          !f.isBinary &&
          !f.isImage &&
          f.linesCount >= 2 &&
          (boundary === 'line-only' ||
            (boundary === 'smart-folder-file-line' &&
              (lastFittingIdx === -1 || fittingCharsAtLast < safeMin * 0.55)));

        if (canLineSplit && lastFittingIdx !== -1) {
          const currentOverhead = PART_HEADER_BASE + (i - idx + 1 + dirsInPart.size) * TREE_CHARS_PER_ITEM;
          const remainingBudget = safeMax - accEntries - currentOverhead - FILE_WRAPPER_OVERHEAD - f.path.length * 2;
          const minNeeded = Math.max(100, safeMin - accEntries - currentOverhead - FILE_WRAPPER_OVERHEAD - f.path.length * 2);

          if (remainingBudget >= 200) {
            const splitRes = splitFileOnceAtLine(f, Math.min(minNeeded, remainingBudget), remainingBudget);
            if (splitRes) {
              items.splice(i, 1, splitRes[0], splitRes[1]);
              bestInRangeIdx = i;
              lastFittingIdx = i;
            }
          }
        }
        break;
      }

      accEntries += entrySize;
      lastFittingIdx = i;
      fittingCharsAtLast = totalWithItem;

      if (totalWithItem >= safeMin) {
        const lvl = i + 1 < items.length ? getBoundaryLevel(items[i], items[i + 1]) : 4;
        if (lvl > bestInRangeLevel || (lvl === bestInRangeLevel && i > bestInRangeIdx)) {
          bestInRangeLevel = lvl;
          bestInRangeIdx = i;
        }
      }
    }

    // If even the first item alone exceeds safeMax (e.g. file-only mode or large binary), keep it intact
    if (lastFittingIdx === -1) {
      const slice = [items[idx]];
      groups.push({
        files: slice,
        boundaryReason: describeBoundary(items[idx], items[idx + 1]),
        exceedsMaxRange: true,
      });
      idx++;
      continue;
    }

    // If we reached the very end of the codebase cleanly inside maxChars, take all remaining
    const chosenEnd =
      lastFittingIdx === items.length - 1
        ? lastFittingIdx
        : bestInRangeIdx !== -1
        ? bestInRangeIdx
        : lastFittingIdx;

    const slice = items.slice(idx, chosenEnd + 1);
    groups.push({
      files: slice,
      boundaryReason: describeBoundary(items[chosenEnd], items[chosenEnd + 1]),
    });
    idx = chosenEnd + 1;
  }

  return finalizeParts(groups);
}

export function splitCodebase(
  files: IngestedFile[],
  config: SplitConfig
): CodebasePart[] {
  const ordered = orderFilesByFolderTree(files);

  if (config.mode === 'equal-parts') {
    return splitIntoEqualParts(ordered, config.partsCount, config.boundary);
  }
  if (config.mode === 'char-range') {
    return splitByCharacterRange(ordered, config.minChars, config.maxChars, config.boundary);
  }

  return finalizeParts([
    { files: ordered, boundaryReason: 'Complete codebase (single output)' },
  ]);
}
