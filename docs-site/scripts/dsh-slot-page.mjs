import assert from "node:assert/strict";
import pin from "../../dsh-pin.json" with { type: "json" };
import captions from "../lib/dsh-slot-labels.json" with { type: "json" };
import catalog from "../lib/dsh-slots.json" with { type: "json" };

// A normal docs build needs no network or second checkout. The patched-host
// job also reproduces the snapshot from the exact Git objects in the DSH pin.
assert(
  catalog.version === pin.version && catalog.commit === pin.commit,
  "DSH pin changed. Run pnpm docs:slots --source <deepseek-harness checkout>.",
);
const entries = [...catalog.slots, ...catalog.factories];
assert.deepEqual(
  entries.map((item) => item.key).sort(),
  Object.keys(captions.labels).sort(),
  "Update docs-site/lib/dsh-slot-labels.json for the current DSH client contracts.",
);
for (const { key } of entries) {
  const label = captions.labels[key];
  const area = captions.areas[label.area];
  assert(
    label.zh?.trim() && label.en?.trim() && area?.zh && area?.en,
    `Incomplete DSH slot caption for ${key}`,
  );
}
export const slotCount = catalog.slots.length;
export const factoryCount = catalog.factories.length;

export function dshSlotPage(lang, page) {
  const zh = lang === "zh";
  const text = (cn, en) => (zh ? cn : en);
  const upstream = `${pin.repository.replace(/\.git$/, "")}/blob/${pin.commit}`;
  const title = text(
    "DSH 官方客户端扩展位",
    "Official DSH client extension points",
  );
  const description = text(
    `按用途、插槽名或包名查找 DSH ${pin.version} 的 ${slotCount} 个官方插槽和 ${factoryCount} 个组件工厂。每项都可跳到对应的源码声明。`,
    `Find ${slotCount} slots and ${factoryCount} component factories in DSH ${pin.version} by purpose, name or package. Each entry links to its declaration.`,
  );
  const body = [
    "import { DshSlotFinder } from '@/components/mdx/dsh-slots';",
    "",
    text("## 查找扩展位", "## Find an extension point"),
    "",
    text(
      "给现有界面加按钮或图标，先筛选「可追加」。要在自己的页面复用目录选择器等控件，切到「组件工厂」。",
      "For a new button or icon, filter by “Additive lists”. To reuse a control such as a directory picker on your own page, choose “Component factories”.",
    ),
    "",
    `<DshSlotFinder lang="${lang}" />`,
    "",
    text("## 常见接入位置", "## Common integration points"),
    "",
    text(
      "| 想做的事 | 插槽 | 接入要点 |",
      "| Goal | Slot | Integration notes |",
    ),
    "| --- | --- | --- |",
    ...[
      [
        "标记会话位置",
        "Mark a session",
        "sidebar.session.row.trailing",
        "放在时间之后，只显示非交互图标",
        "Put a non-interactive icon after the timestamp",
      ],
      [
        "补充悬停说明",
        "Explain a session marker",
        "sidebar.session.row.hover",
        "在会话悬浮卡中加一行说明",
        "Add a line to the session hover card",
      ],
      [
        "增加标题栏操作",
        "Add a header action",
        "conversation.session.header.actions",
        "当前会话标题旁的按钮",
        "Place a button beside the session title",
      ],
      [
        "增加输入工具",
        "Extend the composer",
        "conversation.input.right",
        "显示在发送按钮前",
        "Place a control before Send",
      ],
      [
        "增加设置页",
        "Add a settings page",
        "settings.section",
        "使用自己的分区 id，可配合 `settings.section.icon`",
        "Give the section its own id and optionally use `settings.section.icon`",
      ],
      [
        "增加主导航页",
        "Add a main page",
        "sidebar.panellist",
        "配合 `main`，让导航 id 与内容 key 一致",
        "Pair with `main` using the navigation id as the content key",
      ],
    ].map(([cn, en, key, note, hint]) => {
      const slot = catalog.slots.find((item) => item.key === key);
      assert(slot?.kind === "list", `Review the quick start for ${key}`);
      const href = `${upstream}/${slot.source.replace(/:(\d+)$/, "#L$1")}`;
      return `| ${text(cn, en)} | [\`${key}\`](${href}) | ${text(note, hint)} |`;
    }),
    "",
    text("## 注册一个会话标记", "## Register a session marker"),
    "",
    text(
      "在客户端插件中声明 `inject: ['slots']`。下面的 `apply` 用星号标记会话。`isStarred` 由插件提供，读取本地状态。图标和悬浮说明都可以使用行属性 `sessionId`，无需逐条打开会话。",
      "Declare `inject: ['slots']` in the client plugin. This `apply` adds a star to selected sessions. Supply `isStarred` from local state. Both the icon and the hover card can use the row’s `sessionId` without opening each session.",
    ),
    "",
    "```js",
    "function apply(ctx) {",
    "  const name = 'sidebar.session.row.trailing'",
    "  ctx.slots.inject(name, () => ctx.slots.register(",
    "    { name, id: 'my-plugin-star', order: 100 },",
    "    ({ sessionId }) => isStarred(sessionId)",
    `      ? React.createElement('span', { role: 'img', 'aria-label': '${text("已收藏", "Starred")}' }, '★')`,
    "      : null,",
    "  ))",
    "}",
    "```",
    "",
    text(
      "先等声明插槽的组件挂载，再注册内容。验证时打开已有消息的会话，查看侧栏时间旁的星号。若要支持点击，请改用 `sidebar.workspaces.session.row.action`。",
      "Register when the declaring component mounts. Open a starred session with messages and check the icon beside its timestamp. For a clickable action use `sidebar.workspaces.session.row.action`.",
    ),
    "",
    text("## 注册方式与作用域", "## Registration and scope"),
    "",
    text("| 类型 | 注册时的选择 |", "| Kind | How to register |"),
    "| --- | --- |",
    ...[
      [
        "list",
        "使用独立的 `id` 追加，以 `order` 排序。先检查调用方是否限定可见的 id。同名 id 会与原条目竞争。",
        "Use a unique `id` and optionally set `order`. Check whether the caller filters visible ids. Reusing an id competes with the original entry.",
      ],
      [
        "keyed",
        "按调用方传入的键匹配。同键注册可能覆盖已有内容。",
        "Match a key requested by the caller. Reusing a key can replace existing content.",
      ],
      [
        "single",
        "只渲染优先级胜出的一个实现。",
        "Only the winning registration renders.",
      ],
      [
        "chain",
        "按优先级调用 `select`，首个非空匹配生效。没有匹配时展示默认内容。",
        "The first non-null `select` result wins in priority order. No match uses the fallback.",
      ],
      [
        "hoc",
        "包裹已有内容，需要保留原界面时渲染一次 `children`。",
        "Wrap the supplied content. Render `children` once to preserve it.",
      ],
    ].map(([kind, cn, en]) => `| \`${kind}\` | ${text(cn, en)} |`),
    "",
    text(
      "`root` 使用全局状态。`session` 要求绑定会话。`session-maybe` 在没有会话时也能渲染，读取会话前先判空。",
      "`root` uses global state. `session` requires a bound session. `session-maybe` can render without one, so check for a session before reading it.",
    ),
    "",
    text(
      "用 `renderFactorySlot()` 在页面里渲染组件工厂。`SlotFactoryMap` 定义工厂，`SlotMap` 定义插槽。",
      "Call `renderFactorySlot()` to render a component factory. See `SlotFactoryMap` for factories and `SlotMap` for slots.",
    ),
    "",
    text("## 版本与源码", "## Version and source"),
    "",
    text(
      "本页跟随 Studio 的 `dsh-pin.json`，只收录官方客户端声明。Studio 补丁添加的入口不计入清单。实际可用性取决于当前宿主已启用的插件和已挂载的界面。",
      "This list follows Studio’s `dsh-pin.json`. It covers upstream client declarations only and excludes Studio patches. Availability depends on enabled plugins and mounted views.",
    ),
    "",
    text(
      `- [官方插槽契约](${upstream}/docs/subsystems/slots.zh.md) · [组件工厂](${upstream}/packages/client/ui-slots/README.zh.md) · [插件开发指南](../ecosystem/dsh-plugin-authoring.mdx)`,
      `- [Slot contract](${upstream}/docs/subsystems/slots.md) · [Component factories](${upstream}/packages/client/ui-slots/README.md) · [Plugin authoring](../ecosystem/dsh-plugin-authoring.mdx)`,
    ),
    `- [CLIENT_SLOT_API](${upstream}/packages/extensions/cordis-client-runner/src/client/slot-catalog.ts) · [src/client/dsh/session-location.mjs](https://github.com/kingsoftcloud/agentkit-studio/blob/main/src/client/dsh/session-location.mjs)`,
  ];
  return page(title, description, body.join("\n"), lang);
}
