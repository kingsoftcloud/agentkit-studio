"use client";

import { Check, Copy, Download, ExternalLink, Search, X } from "lucide-react";
import { useState } from "react";
import {
  areas,
  factories,
  type Language,
  type Row,
  slots,
  toCsv,
  upstream,
  version,
} from "@/lib/dsh-slot-reference";

const previewSize = 8;
const control =
  "h-9 rounded-lg border border-fd-border bg-fd-background px-3 text-sm text-fd-foreground";
const button =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium hover:bg-fd-accent disabled:opacity-50 disabled:cursor-default";

function download(items: Row[], factory: boolean) {
  const url = URL.createObjectURL(
    new Blob([toCsv(items)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = factory
    ? "dsh-component-factories.csv"
    : "dsh-client-slots.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Entry({ row, lang }: { row: Row; lang: Language }) {
  const [copied, setCopied] = useState(false);
  const zh = lang === "zh";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt(zh ? "复制名称" : "Copy name", row.key);
    }
  };
  const quick = row.kind === "list";
  const hint = quick
    ? zh
      ? "可追加"
      : "Additive"
    : row.risk === "shadows-shipped-ui"
      ? zh
        ? "可能替换"
        : "May replace"
      : row.risk === "wraps-owner-content"
        ? zh
          ? "包裹内容"
          : "Wrapper"
        : "";
  const copyLabel = (zh ? "复制名称 " : "Copy name ") + row.key;

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex items-center gap-1">
          <code className="min-w-0 select-all text-[13px] font-semibold [overflow-wrap:anywhere]">
            {row.key}
          </code>
          <button
            type="button"
            onClick={copy}
            className={`${button} shrink-0 text-fd-muted-foreground`}
            aria-label={copyLabel}
            title={copyLabel}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span role="status" className="sr-only">
              {copied && (zh ? "已复制" : "Copied")}
            </span>
          </button>
        </div>
        <p className="text-sm leading-6">{row.label[lang]}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fd-muted-foreground">
          <span>{row.area[lang]}</span>
          <a
            href={row.link}
            target="_blank"
            rel="noreferrer"
            title={row.source}
            className="inline-flex min-w-0 items-center gap-1 hover:text-fd-primary hover:underline"
          >
            <span className="[overflow-wrap:anywhere]">{row.pkg}</span>
            <ExternalLink size={12} className="shrink-0" />
          </a>
          {row.example && (
            <a
              href={`${upstream}/packages/extensions/cordis-client-runner/src/client/slot-catalog.ts#L${row.example}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[var(--ak-blue-strong)] hover:underline"
            >
              {zh ? "注册示例" : "Example"}
              <ExternalLink size={12} />
            </a>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs leading-5 text-fd-muted-foreground">
        {hint && (
          <span className={quick ? "text-teal-700 dark:text-teal-300" : ""}>
            {hint}
          </span>
        )}
        {row.kind && (
          <code className="rounded bg-fd-muted px-1.5 py-0.5">{row.kind}</code>
        )}
        <code className="rounded border border-fd-border px-1.5 py-0.5">
          {row.scope}
        </code>
      </div>
    </li>
  );
}

export function DshSlotFinder({ lang }: { lang: Language }) {
  const zh = lang === "zh";
  const [factory, setFactory] = useState(false);
  const [query, setQuery] = useState("");
  const [area, setArea] = useState("");
  const [additive, setAdditive] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const items = factory ? factories : slots;
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = items.filter(
    (row) =>
      (!area || row.label.area === area) &&
      (!additive || row.kind === "list") &&
      terms.every((term) => row.search.includes(term)),
  );
  // Prefer matching contract names over words that only occur in a category.
  if (query.trim()) {
    const matchesKey = (row: Row) =>
      terms.every((term) => row.key.toLowerCase().includes(term));
    matches.sort((a, b) => Number(matchesKey(b)) - Number(matchesKey(a)));
  }
  const reset = () => {
    setArea("");
    setQuery("");
    setAdditive(false);
    setExpanded(false);
  };
  const placeholder = zh
    ? "搜索用途、名称或包名"
    : "Search by purpose, name or package";
  const areaLabel = zh ? "全部区域" : "All areas";

  return (
    <section
      className="not-prose my-5 min-w-0 rounded-xl border border-fd-border text-fd-foreground"
      aria-label={zh ? "扩展位清单" : "Extension points"}
    >
      <div className="rounded-t-xl bg-fd-muted/40 px-4 pt-3 pb-2">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-lg border border-fd-border bg-fd-background p-0.5">
            {[false, true].map((isFactory) => (
              <button
                key={String(isFactory)}
                type="button"
                aria-pressed={factory === isFactory}
                className={`${button} aria-pressed:bg-fd-accent aria-pressed:text-fd-accent-foreground`}
                onClick={() => {
                  if (isFactory !== factory) {
                    reset();
                    setFactory(isFactory);
                  }
                }}
              >
                {isFactory
                  ? zh
                    ? "组件工厂"
                    : "Component factories"
                  : zh
                    ? "插槽"
                    : "Slots"}
                <span className="tabular-nums text-fd-muted-foreground">
                  {isFactory ? factories.length : slots.length}
                </span>
              </button>
            ))}
          </div>
          <span className="font-mono text-xs text-fd-muted-foreground">
            DSH {version}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-56">
            <Search
              size={15}
              className="absolute top-2.5 left-3 text-fd-muted-foreground"
            />
            <input
              type="text"
              aria-label={placeholder}
              placeholder={placeholder}
              className={`${control} w-full ps-9 pe-8`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setExpanded(false);
              }}
            />
            {query && (
              <button
                type="button"
                className={`${button} absolute end-0.5 top-1`}
                aria-label={zh ? "清空搜索" : "Clear search"}
                onClick={() => setQuery("")}
              >
                <X size={15} />
              </button>
            )}
          </div>
          <select
            className={`${control} max-w-full cursor-pointer`}
            aria-label={areaLabel}
            value={area}
            onChange={(e) => {
              setArea(e.target.value);
              setExpanded(false);
            }}
          >
            <option value="">{areaLabel}</option>
            {Object.entries(areas)
              .filter(([id]) => items.some((row) => row.label.area === id))
              .map(([id, label]) => (
                <option value={id} key={id}>
                  {label[lang]}
                </option>
              ))}
          </select>
          {!factory && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-sm">
              <input
                type="checkbox"
                checked={additive}
                onChange={(e) => {
                  setAdditive(e.target.checked);
                  setExpanded(false);
                }}
              />
              {zh ? "可追加" : "Additive lists"}
            </label>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fd-muted-foreground">
          <span className="tabular-nums" role="status">
            {zh ? `匹配 ${matches.length} 项` : `${matches.length} matches`}
          </span>
          {(query || area || additive) && (
            <button type="button" className={button} onClick={reset}>
              {zh ? "重置" : "Reset"}
            </button>
          )}
          <button
            type="button"
            disabled={!matches.length}
            onClick={() => download(matches, factory)}
            className={`${button} ms-auto`}
          >
            <Download size={14} />
            {zh ? "导出 CSV" : "Export CSV"}
          </button>
        </div>
      </div>
      {matches.length ? (
        <ul className="divide-y divide-fd-border border-t border-fd-border">
          {(expanded ? matches : matches.slice(0, previewSize)).map((row) => (
            <Entry key={row.key} row={row} lang={lang} />
          ))}
        </ul>
      ) : (
        <p className="p-6 text-center text-sm text-fd-muted-foreground">
          {zh
            ? "没有匹配项，请更换关键词或重置筛选。"
            : "No results. Try another term or reset the filters."}
        </p>
      )}
      {matches.length > previewSize && (
        <button
          type="button"
          className="w-full cursor-pointer rounded-b-xl border-t border-fd-border p-3 text-sm font-medium hover:bg-fd-muted"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          {expanded
            ? zh
              ? "收起"
              : "Show fewer"
            : zh
              ? `显示全部 ${matches.length} 项`
              : `Show all ${matches.length}`}
        </button>
      )}
    </section>
  );
}
