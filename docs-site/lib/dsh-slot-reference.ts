import captions from "./dsh-slot-labels.json";
import catalog from "./dsh-slots.json";

export type Language = "zh" | "en";
export type Caption = Record<Language, string>;
export type Entry = {
  key: string;
  pkg: string;
  scope: string;
  kind?: string;
  parent?: string;
  risk?: string;
  example?: number;
  source: string;
};

const labels: Record<string, Caption & { area: string }> = captions.labels;
export const areas: Record<string, Caption> = captions.areas;
export const upstream = `https://github.com/deepseek-ai/deepseek-harness/blob/${catalog.commit}`;
export const version = catalog.version;

function describe(entry: Entry) {
  const label = labels[entry.key];
  const area = areas[label.area];
  return {
    ...entry,
    label,
    area,
    link: `${upstream}/${entry.source.replace(/:(\d+)$/, "#L$1")}`,
    search: [
      entry.key,
      entry.pkg,
      entry.scope,
      entry.kind,
      label.zh,
      label.en,
      area.zh,
      area.en,
    ]
      .join(" ")
      .toLowerCase(),
  };
}

export const slots = catalog.slots.map(describe);
export const factories = catalog.factories.map(describe);
export type Row = ReturnType<typeof describe>;

export function toCsv(items: Row[]) {
  const records = [
    [
      "DSH",
      "Name",
      "用途",
      "Purpose",
      "区域",
      "Area",
      "Kind",
      "Scope",
      "Package",
      "Parent",
      "Replace risk",
      "Source",
    ],
    ...items.map((row) => [
      version,
      row.key,
      row.label.zh,
      row.label.en,
      row.area.zh,
      row.area.en,
      row.kind ?? "factory",
      row.scope,
      row.pkg,
      row.parent ?? "",
      row.risk ?? "",
      row.link,
    ]),
  ];
  return `\uFEFF${records.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\r\n")}`;
}

// The site's Copy Markdown and llms.txt exports cannot render a React widget.
export function catalogMarkdown(lang: Language) {
  return [slots, factories]
    .map((items, index) =>
      [
        `### ${(lang === "zh" ? ["插槽", "组件工厂"] : ["Slots", "Component factories"])[index]}`,
        "",
        lang === "zh"
          ? "| 扩展位 | 用途 | 类型 | 作用域 | 包名 |"
          : "| Name | Purpose | Kind | Scope | Package |",
        "| --- | --- | --- | --- | --- |",
        ...items.map(
          (row) =>
            `| [${row.key}](${row.link}) | ${row.label[lang]} | ${row.kind ?? "factory"} | ${row.scope} | ${row.pkg} |`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
}
