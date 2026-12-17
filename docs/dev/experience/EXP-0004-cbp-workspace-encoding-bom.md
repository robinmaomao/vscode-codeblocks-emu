---
id: EXP-0004
title: .cbp / .workspace 写入规范化：编码与 BOM 保持 + TinyXML 转义 + canonical 对齐
date: 2026-12-17
version: 0.10.4
category: project-io
tags: [cbp, workspace, encoding, bom, tinyxml, canonical, preserve]
---

# EXP-0004 .cbp / .workspace 写入规范化：编码与 BOM 保持 + TinyXML 转义 + canonical 对齐

> 一句话结论：工程文本 I/O 必须单点收口（保留原编码/BOM），XML 改写用引号/注释/CDATA 感知的扫描器而不是正则，canonical 序列化严格对齐 CB `ExportTargetAsProject`，有意差异写进对照文档。

## 现象

- 同一个 `.cbp` 经不同入口（UI 面板 / API / CLI / workspace 保存）写回后文本不一致：元素顺序、默认值省略、Unit 排序、属性引号/实体写法各不相同。
- UTF-8 BOM 丢失、XML 声明固定为 `UTF-8` 而文件实际是 GBK；已有注释缩进被破坏。
- 正则改写可能误命中 `<UnitsGlob>` 或插件数据里嵌套的 `<Unit>`。

## 根因

- 工程文件转义/改写逻辑分散在 5 处（各写各的正则），没有唯一的 XML 编解码入口。
- canonical 保存路径固定写 UTF-8、固定声明 `UTF-8`，未沿用原文件的编码与 BOM 元数据。
- canonical 顺序/默认值规则没有逐项对照 CB `ProjectLoader::ExportTargetAsProject`。

## 修复

- `src/model/xml.ts`：唯一转义入口，按 TinyXML `EncodeString` / `TiXmlAttribute::Print` 处理 `& < > " '`、控制字符与十进制/十六进制实体；属性原值含双引号时改用单引号包裹。
- `src/model/xmlText.ts`：引号、注释、CDATA、处理指令感知的标签定位与属性读写；Unit / workspace 依赖写回只改目标片段，未命中的字节保持不变。
- `src/model/projectTextFile.ts`：统一工程文本 I/O——识别 UTF-8/GBK 与 BOM；所有 `.cbp` / `.workspace` 写入沿用原元数据；canonical XML 声明同步实际编码；新文件默认 UTF-8 无 BOM。
- `src/model/projectWriter.ts`：canonical 严格对齐 `ExportTargetAsProject`——项目/目标/Unit 元素顺序、默认值省略、`CommandsOnly` 不写输出块、Unit 按文件名排序、`UnitsGlob` 原位透传、Extensions 排序并跳过空元素；注释与未知节点保留（CB 会丢弃，属有意差异）；`preserve` 模式除目标 `compile` / `link` 片段外逐字节相同。
- 决策与差异记录：`docs/dev/decisions.md` D-23 / D-25；`docs/guide/alignment.md`。

## 验证

- `test-xml-text` 18 断言、`test-writer-cb-order` 26 断言、`test-project-encoding` 36 断言；Unit / workspace / roundtrip / unknown-node / GBK-BOM 编码回归全部通过。
- 契约 3/3、无头全量、打包冒烟通过（见 0.10.3 / 0.10.4 测试报告）。

## 可复用规则

- 写 `.cbp` / `.workspace` 一律走 `projectTextFile` 与 `xmlText` 扫描器，禁止新写正则改写。
- 保留原编码/BOM 与 XML 声明；不要「顺手统一成 UTF-8」。
- 序列化顺序与默认值规则以 CB 源码为准，逐项写测试；有意差异同步 `alignment.md` 与 `decisions.md`。
- `preserve` 用最小片段替换（除目标片段外逐字节不变），canonical 才做整体重排。

## 相关

- [0.10.4 发布说明](../../release/0.10.4.md) · [0.10.3 发布说明](../../release/0.10.3.md) · [对齐对照](../../guide/alignment.md)
- 决策：[decisions.md](../decisions.md) D-23 / D-25
