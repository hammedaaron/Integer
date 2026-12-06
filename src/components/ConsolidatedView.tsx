import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Copy,
  Check,
  Download,
  Search,
  FileText,
  Image as ImageIcon,
  Loader2,
  Layers,
  Scissors,
  FolderTree,
  Package,
  Files,
  AlertTriangle,
} from 'lucide-react';
import {
  IngestedFile,
  IngestionStats,
  FileTreeNode,
  SplitConfig,
  SplitMode,
  SplitBoundary,
  CodebasePart,
} from '../types';
import {
  generateConsolidatedTxt,
  generateConsolidatedMarkdown,
  generateConsolidatedJson,
  downloadFile,
  downloadBlob,
} from '../utils/formatter';
import { formatBytes } from '../utils/fileScanner';
import { generateDocxDocument } from '../utils/docxExport';
import { splitCodebase, estimateEntryChars } from '../utils/codebaseSplitter';
import {
  downloadAllPartsAsZip,
  downloadAllPartsSeparately,
  downloadSinglePart,
  ExportFormat,
  formatPartAsString,
} from '../utils/partsDownload';

interface ConsolidatedViewProps {
  files: IngestedFile[];
  stats: IngestionStats;
  tree: FileTreeNode;
}

export const ConsolidatedView: React.FC<ConsolidatedViewProps> = ({
  files,
  stats,
  tree,
}) => {
  const [viewMode, setViewMode] = useState<'document' | 'raw-txt' | 'raw-md' | 'raw-json'>('document');
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLabel, setCopiedLabel] = useState<string>('Copied to Clipboard!');
  const [selectedFilterExt, setSelectedFilterExt] = useState<string>('all');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgressText, setExportProgressText] = useState<string>('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccessNote, setExportSuccessNote] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Split configuration state
  const [splitConfig, setSplitConfig] = useState<SplitConfig>({
    mode: 'none',
    partsCount: 2,
    minChars: 40000,
    maxChars: 50000,
    boundary: 'smart-folder-file-line',
  });
  const [multiPartDownloadMethod, setMultiPartDownloadMethod] = useState<'zip' | 'separate'>('zip');
  const [selectedPartView, setSelectedPartView] = useState<'all' | number>('all');

  // Compute total estimated characters in full codebase
  const totalEstimatedChars = useMemo(() => {
    let sum = 500;
    for (const f of files) {
      sum += estimateEntryChars(f) + 55;
    }
    return sum;
  }, [files]);

  // Compute split parts cleanly
  const splitParts: CodebasePart[] = useMemo(() => {
    return splitCodebase(files, splitConfig);
  }, [files, splitConfig]);

  const isSplitActive = splitConfig.mode !== 'none' && splitParts.length > 1;

  // Keep selectedPartView valid when split parts count changes
  useEffect(() => {
    if (splitConfig.mode === 'none') {
      setSelectedPartView('all');
    } else if (typeof selectedPartView === 'number' && selectedPartView >= splitParts.length) {
      setSelectedPartView(0);
    }
  }, [splitConfig.mode, splitParts.length, selectedPartView]);

  // Active part object when inspecting a single part
  const activePart: CodebasePart | null = useMemo(() => {
    if (typeof selectedPartView === 'number' && splitParts[selectedPartView]) {
      return splitParts[selectedPartView];
    }
    return null;
  }, [selectedPartView, splitParts]);

  // Files currently shown in the preview frame (either selected part or whole codebase)
  const previewSourceFiles = useMemo(() => {
    if (activePart) return activePart.files;
    return files;
  }, [activePart, files]);

  // Lazily generate raw text only for the currently selected raw preview tab
  const rawPreviewContent = useMemo(() => {
    if (viewMode === 'document') return '';
    const targetFiles = activePart ? activePart.files : files;
    const targetStats = activePart ? activePart.stats : stats;
    const targetTree = activePart ? activePart.tree : tree;
    const partMeta =
      activePart && activePart.totalParts > 1
        ? {
            partNumber: activePart.partNumber,
            totalParts: activePart.totalParts,
            boundaryReason: activePart.splitBoundaryReason,
          }
        : undefined;

    if (viewMode === 'raw-txt') {
      return generateConsolidatedTxt(targetFiles, targetStats, targetTree, partMeta);
    }
    if (viewMode === 'raw-md') {
      return generateConsolidatedMarkdown(targetFiles, targetStats, targetTree, partMeta);
    }
    return generateConsolidatedJson(targetFiles, targetStats, targetTree, partMeta);
  }, [viewMode, activePart, files, stats, tree]);

  const availableExtensions = useMemo(() => {
    const set = new Set<string>();
    previewSourceFiles.forEach((f) => {
      if (f.extension) set.add(f.extension.toLowerCase());
    });
    return Array.from(set).sort();
  }, [previewSourceFiles]);

  const filteredFiles = useMemo(() => {
    return previewSourceFiles.filter((f) => {
      if (selectedFilterExt !== 'all' && f.extension.toLowerCase() !== selectedFilterExt) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return f.path.toLowerCase().includes(q) || f.content.toLowerCase().includes(q);
    });
  }, [previewSourceFiles, selectedFilterExt, searchQuery]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopiedLabel(label);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopy = async () => {
    const format: 'txt' | 'md' | 'json' =
      viewMode === 'raw-md' ? 'md' : viewMode === 'raw-json' ? 'json' : 'txt';

    if (activePart) {
      const content = formatPartAsString(activePart, format);
      await copyText(content, `Copied Part ${activePart.partNumber}/${activePart.totalParts}!`);
      return;
    }

    const content =
      format === 'md'
        ? generateConsolidatedMarkdown(files, stats, tree)
        : format === 'json'
        ? generateConsolidatedJson(files, stats, tree)
        : generateConsolidatedTxt(files, stats, tree);
    await copyText(content, 'Copied to Clipboard!');
  };

  const showSuccessBanner = (msg: string) => {
    setExportSuccessNote(msg);
    setTimeout(() => {
      setExportSuccessNote((curr) => (curr === msg ? null : curr));
    }, 5000);
  };

  // Main download handler: downloads all split parts when split mode is active,
  // or full single file when unsplit. Never modifies or deletes the codebase.
  const handleDownload = async (targetFormat: ExportFormat) => {
    const timestamp = new Date().toISOString().slice(0, 10);
    setExportError(null);

    try {
      setIsExporting(true);

      if (isSplitActive) {
        if (multiPartDownloadMethod === 'zip') {
          setExportProgressText(`Packaging ${splitParts.length} parts (.${targetFormat})...`);
          await downloadAllPartsAsZip(splitParts, targetFormat, (cur, tot) => {
            setExportProgressText(`Preparing part ${cur}/${tot} (.${targetFormat})...`);
          });
          showSuccessBanner(
            `Downloaded ${splitParts.length} parts (.${targetFormat}) as ZIP — codebase kept intact.`
          );
        } else {
          setExportProgressText(`Downloading ${splitParts.length} parts...`);
          await downloadAllPartsSeparately(splitParts, targetFormat, (cur, tot) => {
            setExportProgressText(`Downloading part ${cur}/${tot} (.${targetFormat})...`);
          });
          showSuccessBanner(
            `Downloaded ${splitParts.length} separate .${targetFormat} files — codebase kept intact.`
          );
        }
        return;
      }

      // Single unsplit export
      if (targetFormat === 'docx') {
        setExportProgressText('Generating .docx...');
        const docxBlob = await generateDocxDocument(files, stats, tree);
        downloadBlob(docxBlob, `codebase-${timestamp}.docx`);
      } else if (targetFormat === 'txt') {
        downloadFile(
          generateConsolidatedTxt(files, stats, tree),
          `codebase-${timestamp}.txt`,
          'text/plain;charset=utf-8'
        );
      } else if (targetFormat === 'md') {
        downloadFile(
          generateConsolidatedMarkdown(files, stats, tree),
          `codebase-${timestamp}.md`,
          'text/markdown;charset=utf-8'
        );
      } else if (targetFormat === 'json') {
        downloadFile(
          generateConsolidatedJson(files, stats, tree),
          `codebase-${timestamp}.json`,
          'application/json;charset=utf-8'
        );
      }

      showSuccessBanner(`Exported codebase (.${targetFormat}) — codebase kept intact.`);
    } catch (err) {
      console.error(`Failed to export ${targetFormat}`, err);
      setExportError(`Failed to generate .${targetFormat} export. Please try again.`);
    } finally {
      setIsExporting(false);
      setExportProgressText('');
    }
  };

  const handleDownloadOnePart = async (part: CodebasePart, targetFormat: ExportFormat) => {
    setExportError(null);
    try {
      setIsExporting(true);
      setExportProgressText(`Exporting Part ${part.partNumber}/${part.totalParts}...`);
      await downloadSinglePart(part, targetFormat);
      showSuccessBanner(
        `Downloaded Part ${part.partNumber} of ${part.totalParts} (.${targetFormat}) — codebase kept intact.`
      );
    } catch (err) {
      console.error('Failed to export part', err);
      setExportError(`Failed to download Part ${part.partNumber}. Please try again.`);
    } finally {
      setIsExporting(false);
      setExportProgressText('');
    }
  };

  const handleSplitModeChange = (mode: SplitMode) => {
    setSplitConfig((prev) => ({ ...prev, mode }));
    if (mode === 'none') {
      setSelectedPartView('all');
    } else {
      setSelectedPartView(0);
    }
  };

  const scrollToAnchor = (fileId: string) => {
    const el = document.getElementById(`file-block-${fileId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="space-y-3">
      {/* Controls Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
        {/* Mode Selector */}
        <div className="flex items-center gap-1 p-1 bg-neutral-100 dark:bg-neutral-800 rounded-lg text-xs font-medium">
          <button
            id="tab-mode-document"
            type="button"
            onClick={() => setViewMode('document')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
              viewMode === 'document'
                ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
            title="Unified document stream with code blocks and inline visual images"
          >
            <Layers className="w-3.5 h-3.5 text-blue-500" />
            <span>Document Flow (With Images)</span>
          </button>

          <button
            id="tab-mode-txt"
            type="button"
            onClick={() => setViewMode('raw-txt')}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              viewMode === 'raw-txt'
                ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            .TXT
          </button>

          <button
            id="tab-mode-md"
            type="button"
            onClick={() => setViewMode('raw-md')}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              viewMode === 'raw-md'
                ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            .MD
          </button>

          <button
            id="tab-mode-json"
            type="button"
            onClick={() => setViewMode('raw-json')}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              viewMode === 'raw-json'
                ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            .JSON
          </button>
        </div>

        {/* Action Buttons: Copy to Clipboard & Direct Downloads (Part-aware) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            id="btn-copy-to-clipboard"
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 text-xs font-medium hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors shadow-xs"
            title={
              activePart
                ? `Copy Part ${activePart.partNumber} of ${activePart.totalParts} to clipboard`
                : 'Copy entire consolidated text format to clipboard'
            }
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  {copiedLabel}
                </span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>
                  {activePart ? `Copy Part ${activePart.partNumber}` : 'Copy to Clipboard'}
                </span>
              </>
            )}
          </button>

          <button
            id="btn-download-txt"
            type="button"
            disabled={isExporting}
            onClick={() => handleDownload('txt')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-medium hover:bg-neutral-800 dark:hover:bg-neutral-200 transition-colors shadow-xs disabled:opacity-60"
            title={
              isSplitActive
                ? `Download all ${splitParts.length} divided parts as .txt`
                : 'Export pure consolidated plain text file (.txt)'
            }
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>
              {isSplitActive ? `Export .txt (${splitParts.length} Parts)` : 'Export .txt'}
            </span>
          </button>

          <button
            id="btn-download-docx"
            type="button"
            disabled={isExporting}
            onClick={() => handleDownload('docx')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors shadow-xs disabled:opacity-60"
            title={
              isSplitActive
                ? `Download all ${splitParts.length} divided parts as .docx with embedded images`
                : 'Export Word Document (.docx) with embedded images and directory schematic'
            }
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileText className="w-3.5 h-3.5" />
            )}
            <span>
              {isSplitActive ? `Export .docx (${splitParts.length} Parts)` : 'Export .docx'}
            </span>
          </button>

          <button
            id="btn-download-md"
            type="button"
            disabled={isExporting}
            onClick={() => handleDownload('md')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 text-xs font-medium hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors disabled:opacity-60"
            title={
              isSplitActive
                ? `Export all ${splitParts.length} parts as Markdown (.md)`
                : 'Export Markdown (.md)'
            }
          >
            <span>{isSplitActive ? `.md (${splitParts.length})` : '.md'}</span>
          </button>

          <button
            id="btn-download-json"
            type="button"
            disabled={isExporting}
            onClick={() => handleDownload('json')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 text-xs font-medium hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors disabled:opacity-60"
            title={
              isSplitActive
                ? `Export all ${splitParts.length} parts as JSON (.json)`
                : 'Export JSON structure (.json)'
            }
          >
            <span>{isSplitActive ? `.json (${splitParts.length})` : '.json'}</span>
          </button>
        </div>
      </div>

      {/* Minimalist Codebase Splitting Bar */}
      <div
        id="codebase-split-panel"
        className="p-3 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              <Scissors className="w-3.5 h-3.5 text-neutral-500" />
              <span>Codebase Split:</span>
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg text-xs font-medium">
              <button
                id="btn-split-none"
                type="button"
                onClick={() => handleSplitModeChange('none')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  splitConfig.mode === 'none'
                    ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                Single File (No Split)
              </button>

              <button
                id="btn-split-equal"
                type="button"
                onClick={() => handleSplitModeChange('equal-parts')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  splitConfig.mode === 'equal-parts'
                    ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                Equal Parts
              </button>

              <button
                id="btn-split-range"
                type="button"
                onClick={() => handleSplitModeChange('char-range')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  splitConfig.mode === 'char-range'
                    ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                Character Range
              </button>
            </div>
          </div>

          <div className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400">
            Total: ~{totalEstimatedChars.toLocaleString()} chars • {files.length} files
          </div>
        </div>

        {/* Flexible Split Controls when Equal Parts or Character Range is active */}
        {splitConfig.mode !== 'none' && (
          <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              {splitConfig.mode === 'equal-parts' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="input-parts-count"
                    className="text-neutral-600 dark:text-neutral-400 font-medium"
                  >
                    Parts:
                  </label>
                  <input
                    id="input-parts-count"
                    type="number"
                    min={1}
                    max={200}
                    value={splitConfig.partsCount}
                    onChange={(e) =>
                      setSplitConfig((prev) => ({
                        ...prev,
                        partsCount: Math.max(1, Math.min(200, Number(e.target.value) || 1)),
                      }))
                    }
                    className="w-20 px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-neutral-900"
                  />
                  <div className="flex items-center gap-1">
                    {[2, 3, 4, 5, 8, 10].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSplitConfig((prev) => ({ ...prev, partsCount: n }))}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors ${
                          splitConfig.partsCount === n
                            ? 'bg-neutral-900 text-white border-neutral-900 dark:bg-neutral-100 dark:text-neutral-900 dark:border-neutral-100'
                            : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                        }`}
                      >
                        {n}x
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="input-min-chars"
                    className="text-neutral-600 dark:text-neutral-400 font-medium"
                  >
                    Char Range:
                  </label>
                  <input
                    id="input-min-chars"
                    type="number"
                    min={500}
                    step={1000}
                    value={splitConfig.minChars}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setSplitConfig((prev) => ({
                        ...prev,
                        minChars: val,
                        maxChars: Math.max(prev.maxChars, val),
                      }));
                    }}
                    className="w-28 px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-neutral-900"
                    title="Preferred minimum characters per part"
                  />
                  <span className="text-neutral-400">to</span>
                  <input
                    id="input-max-chars"
                    type="number"
                    min={1000}
                    step={1000}
                    value={splitConfig.maxChars}
                    onChange={(e) => {
                      const val = Math.max(1000, Number(e.target.value) || 1000);
                      setSplitConfig((prev) => ({
                        ...prev,
                        maxChars: val,
                        minChars: Math.min(prev.minChars, val),
                      }));
                    }}
                    className="w-28 px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-neutral-900"
                    title="Maximum characters per part"
                  />
                  <div className="flex flex-wrap items-center gap-1">
                    {[
                      { label: '10k–15k', min: 10000, max: 15000 },
                      { label: '40k–50k', min: 40000, max: 50000 },
                      { label: '80k–100k', min: 80000, max: 100000 },
                      { label: '400k–500k', min: 400000, max: 500000 },
                      { label: '800k–1M', min: 800000, max: 1000000 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setSplitConfig((prev) => ({
                            ...prev,
                            minChars: preset.min,
                            maxChars: preset.max,
                          }))
                        }
                        className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors ${
                          splitConfig.minChars === preset.min &&
                          splitConfig.maxChars === preset.max
                            ? 'bg-neutral-900 text-white border-neutral-900 dark:bg-neutral-100 dark:text-neutral-900 dark:border-neutral-100'
                            : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Boundary Strategy Selector */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                  <FolderTree className="w-3.5 h-3.5" />
                  <span>Split at:</span>
                </span>
                <select
                  id="select-split-boundary"
                  value={splitConfig.boundary}
                  onChange={(e) =>
                    setSplitConfig((prev) => ({
                      ...prev,
                      boundary: e.target.value as SplitBoundary,
                    }))
                  }
                  className="px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 text-xs focus:outline-none"
                >
                  <option value="smart-folder-file-line">
                    Smart (Folder → File → Exact Line)
                  </option>
                  <option value="file-only">
                    Keep Files &amp; Folders Whole
                  </option>
                  <option value="line-only">
                    Exact Line Divisions (Tight Range)
                  </option>
                </select>

                {/* Download Delivery Toggle when split into multiple parts */}
                {splitParts.length > 1 && (
                  <div className="flex items-center gap-1 p-0.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg text-[11px]">
                    <button
                      id="btn-delivery-zip"
                      type="button"
                      onClick={() => setMultiPartDownloadMethod('zip')}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                        multiPartDownloadMethod === 'zip'
                          ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-medium'
                          : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400'
                      }`}
                      title="Bundle all divided parts into one .zip archive"
                    >
                      <Package className="w-3 h-3" />
                      <span>ZIP Bundle</span>
                    </button>
                    <button
                      id="btn-delivery-separate"
                      type="button"
                      onClick={() => setMultiPartDownloadMethod('separate')}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                        multiPartDownloadMethod === 'separate'
                          ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs font-medium'
                          : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400'
                      }`}
                      title="Download each part as a separate file"
                    >
                      <Files className="w-3 h-3" />
                      <span>Separate Files</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Parts Selector & Per-Part Direct Controls */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  id="btn-part-tab-all"
                  type="button"
                  onClick={() => setSelectedPartView('all')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    selectedPartView === 'all'
                      ? 'bg-neutral-900 text-white border-neutral-900 dark:bg-neutral-100 dark:text-neutral-900 dark:border-neutral-100'
                      : 'bg-neutral-50 dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700'
                  }`}
                >
                  All ({splitParts.length} {splitParts.length === 1 ? 'part' : 'parts'})
                </button>

                {splitParts.map((part, idx) => (
                  <button
                    key={part.partNumber}
                    id={`btn-part-tab-${part.partNumber}`}
                    type="button"
                    onClick={() => setSelectedPartView(idx)}
                    className={`px-2.5 py-1 rounded-lg text-xs border transition-colors flex items-center gap-1.5 ${
                      selectedPartView === idx
                        ? 'bg-blue-600 text-white border-blue-600 font-semibold'
                        : 'bg-neutral-50 dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700'
                    }`}
                  >
                    <span>Part {part.partNumber}</span>
                    <span
                      className={`text-[10px] font-mono ${
                        selectedPartView === idx
                          ? 'text-blue-100'
                          : 'text-neutral-500 dark:text-neutral-400'
                      }`}
                    >
                      ~{Math.round(part.charCount / 100) / 10}k
                    </span>
                    {part.exceedsMaxRange && (
                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                    )}
                  </button>
                ))}
              </div>

              {/* Active Part Details & Direct Download Bar */}
              {activePart && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-neutral-50 dark:bg-neutral-800/70 border border-neutral-200 dark:border-neutral-700 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-neutral-800 dark:text-neutral-200">
                      <span>
                        Part {activePart.partNumber} of {activePart.totalParts}
                      </span>
                      <span className="text-neutral-400">•</span>
                      <span className="font-mono text-[11px]">
                        ~{activePart.charCount.toLocaleString()} chars
                      </span>
                      <span className="text-neutral-400">•</span>
                      <span className="text-[11px] text-neutral-600 dark:text-neutral-400">
                        {activePart.files.length} file entries • {activePart.stats.totalLines.toLocaleString()} lines
                      </span>
                    </div>
                    <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                      Split boundary: {activePart.splitBoundaryReason}
                    </div>
                    {activePart.exceedsMaxRange && (
                      <div className="text-[11px] text-amber-600 dark:text-amber-400">
                        Single file exceeds max range while &quot;Keep Files Whole&quot; is active. Switch to Smart or Exact Line Divisions to split it by line.
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      id="btn-download-single-part-txt"
                      type="button"
                      disabled={isExporting}
                      onClick={() => handleDownloadOnePart(activePart, 'txt')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-[11px] font-medium hover:bg-neutral-800 dark:hover:bg-neutral-200 transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      <span>Part {activePart.partNumber} .txt</span>
                    </button>

                    <button
                      id="btn-download-single-part-docx"
                      type="button"
                      disabled={isExporting}
                      onClick={() => handleDownloadOnePart(activePart, 'docx')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium transition-colors"
                    >
                      <FileText className="w-3 h-3" />
                      <span>Part {activePart.partNumber} .docx</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Progress / Status Banners */}
      {isExporting && exportProgressText && (
        <div className="px-3.5 py-2 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-700 dark:text-blue-300 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>{exportProgressText}</span>
        </div>
      )}

      {exportSuccessNote && (
        <div className="px-3.5 py-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5" />
            {exportSuccessNote}
          </span>
          <button
            type="button"
            onClick={() => setExportSuccessNote(null)}
            className="underline ml-3"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Inline Error Banner (if export fails) */}
      {exportError && (
        <div className="px-3.5 py-2 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{exportError}</span>
          <button
            type="button"
            onClick={() => setExportError(null)}
            className="underline ml-3"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-bar: Search & Quick Navigation */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
          <input
            id="input-search-files"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search within files & code..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-900 dark:focus:ring-neutral-200"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          {/* Extension filter */}
          <select
            id="select-ext-filter"
            value={selectedFilterExt}
            onChange={(e) => setSelectedFilterExt(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-800 dark:text-neutral-200 text-xs focus:outline-none"
          >
            <option value="all">All File Types ({previewSourceFiles.length})</option>
            {availableExtensions.map((ext) => (
              <option key={ext} value={ext}>
                {ext.toUpperCase()} files
              </option>
            ))}
          </select>

          {/* Quick jump to file in document */}
          {viewMode === 'document' && (
            <select
              id="select-jump-to-file"
              onChange={(e) => {
                if (e.target.value) scrollToAnchor(e.target.value);
              }}
              defaultValue=""
              className="w-full sm:w-56 px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-800 dark:text-neutral-200 text-xs focus:outline-none"
            >
              <option value="" disabled>
                Jump to file...
              </option>
              {filteredFiles.map((file) => (
                <option key={file.id} value={file.id}>
                  {file.isImage ? '🖼️ ' : file.isBinary ? '📦 ' : '📄 '}
                  {file.path}
                  {file.splitSegmentLabel ? ` (${file.splitSegmentLabel})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Main Preview Frame - UNTRUNCATED WITH INLINE IMAGES AT APPROPRIATE PLACES */}
      {viewMode === 'document' ? (
        <div
          ref={containerRef}
          id="consolidated-document-container"
          className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-950 overflow-hidden shadow-xs"
        >
          {/* Top Status Bar */}
          <div className="flex items-center justify-between px-4 py-2 bg-neutral-900 border-b border-neutral-800 text-xs font-mono text-neutral-400">
            <span className="truncate">
              {activePart
                ? `PART ${activePart.partNumber}/${activePart.totalParts} • ${filteredFiles.length} FILE ENTRIES • ~${activePart.charCount.toLocaleString()} CHARS • ZERO TRUNCATION`
                : `SHOWING ALL ${filteredFiles.length} FILES IN SEQUENCE • ${formatBytes(stats.totalBytes)} • ZERO TRUNCATION`}
            </span>
            <span className="text-[11px] text-emerald-400 font-sans font-medium flex items-center gap-1.5 shrink-0">
              <Check className="w-3.5 h-3.5" />
              Complete stream rendered
            </span>
          </div>

          {/* File Stream Container - Renders every file completely */}
          <div className="p-4 space-y-6 max-h-[720px] overflow-y-auto overflow-x-hidden">
            {filteredFiles.map((file, idx) => (
              <div
                key={file.id}
                id={`file-block-${file.id}`}
                className="rounded-lg border border-neutral-800 bg-neutral-900/50 overflow-hidden transition-all hover:border-neutral-700"
              >
                {/* File Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-neutral-900 border-b border-neutral-800 text-xs font-mono">
                  <div className="flex items-center gap-2 truncate">
                    <span className="text-neutral-500 font-bold">
                      [{idx + 1}/{filteredFiles.length}]
                    </span>
                    {file.isImage ? (
                      <span className="px-1.5 py-0.5 rounded bg-purple-900/50 text-purple-300 text-[10px] font-sans font-semibold flex items-center gap-1 border border-purple-800/60">
                        <ImageIcon className="w-3 h-3" />
                        IMAGE ASSET
                      </span>
                    ) : file.isBinary ? (
                      <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 text-[10px] font-sans">
                        BINARY
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded bg-blue-900/40 text-blue-300 text-[10px] font-sans font-medium">
                        CODE / TEXT
                      </span>
                    )}
                    <span className="text-neutral-200 font-medium truncate">
                      {file.path}
                    </span>
                    {file.splitSegmentLabel && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-900/40 text-amber-300 text-[10px] font-sans">
                        {file.splitSegmentLabel}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-neutral-400">
                    <span>{formatBytes(file.size)}</span>
                    {file.linesCount > 0 && <span>• {file.linesCount} lines</span>}
                  </div>
                </div>

                {/* File Content Body */}
                {file.isImage ? (
                  /* IMAGE SEEN AT APPROPRIATE PLACE IN THE STREAM */
                  <div className="p-5 flex flex-col items-center justify-center bg-neutral-950/80 border-t border-neutral-800/40 space-y-3">
                    {file.imageBlobUrl ? (
                      <div className="p-2 bg-neutral-900 rounded-lg border border-neutral-800 max-w-full flex items-center justify-center">
                        <img
                          src={file.imageBlobUrl}
                          alt={file.name}
                          className="max-h-[320px] max-w-full object-contain rounded"
                        />
                      </div>
                    ) : (
                      <div className="p-8 text-center text-neutral-500 text-xs font-sans">
                        [Image data ready for DOCX embedding]
                      </div>
                    )}

                    <div className="text-center font-sans space-y-1">
                      <p className="text-xs text-neutral-300 font-medium">
                        {file.name} ({formatBytes(file.size)})
                      </p>
                      <p className="text-[11px] text-emerald-400">
                        ✅ Visually embedded in DOCX export • Pure text (.txt) safely excludes corrupted binary characters
                      </p>
                    </div>

                    {file.imageBlobUrl && (
                      <a
                        href={file.imageBlobUrl}
                        download={file.name}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-sans transition-colors"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download Image</span>
                      </a>
                    )}
                  </div>
                ) : file.isBinary ? (
                  <div className="p-4 bg-neutral-950 text-xs font-mono text-neutral-400 italic">
                    {file.content}
                  </div>
                ) : (
                  /* FULL TEXT CONTENT RENDERED WITHOUT TRUNCATION */
                  <div className="p-4 bg-neutral-950 overflow-x-auto text-xs font-mono leading-relaxed text-neutral-200 select-text">
                    <pre className="whitespace-pre">{file.content}</pre>
                  </div>
                )}
              </div>
            ))}

            {filteredFiles.length === 0 && (
              <div className="p-12 text-center text-neutral-400 font-sans text-xs">
                No files match the query &quot;{searchQuery}&quot;
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Raw Consolidated Stream Viewer */
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-950 text-neutral-100 overflow-hidden shadow-xs">
          <div className="flex items-center justify-between px-4 py-2 bg-neutral-900 border-b border-neutral-800 text-xs font-mono text-neutral-400">
            <span className="truncate">
              {activePart
                ? `PART ${activePart.partNumber}/${activePart.totalParts} RAW ${viewMode.replace('raw-', '').toUpperCase()} • ${activePart.files.length} files • ${rawPreviewContent.length.toLocaleString()} chars`
                : `RAW CONSOLIDATED ${viewMode.replace('raw-', '').toUpperCase()} • ${files.length} files • ${rawPreviewContent.length.toLocaleString()} chars • ZERO TRUNCATION`}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                id="btn-quick-download-raw"
                type="button"
                disabled={isExporting}
                onClick={() => {
                  const fmt =
                    viewMode === 'raw-md'
                      ? 'md'
                      : viewMode === 'raw-json'
                      ? 'json'
                      : 'txt';
                  if (activePart) {
                    handleDownloadOnePart(activePart, fmt);
                  } else {
                    handleDownload(fmt);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white transition-colors text-[11px]"
              >
                <Download className="w-3 h-3" />
                <span>
                  {activePart
                    ? `Download Part ${activePart.partNumber} .${viewMode.replace('raw-', '')}`
                    : isSplitActive
                    ? `Download ${splitParts.length} Parts .${viewMode.replace('raw-', '')}`
                    : `Download .${viewMode.replace('raw-', '')}`}
                </span>
              </button>

              <button
                id="btn-quick-copy-raw"
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white transition-colors text-[11px]"
              >
                {copied ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    <span className="text-emerald-400 font-semibold">{copiedLabel}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{activePart ? `Copy Part ${activePart.partNumber}` : 'Copy to Clipboard'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div
            id="consolidated-raw-container"
            className="p-4 overflow-x-auto overflow-y-auto max-h-[650px] font-mono text-xs leading-relaxed text-neutral-200 select-text"
          >
            <pre className="whitespace-pre">{rawPreviewContent}</pre>
          </div>
        </div>
      )}
    </div>
  );
};
