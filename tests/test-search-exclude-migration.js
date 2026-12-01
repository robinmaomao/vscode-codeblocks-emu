// 内置搜索被自动排除项隐藏的回归（src/extension.ts 的写入/迁移逻辑）：
//
// 现场：工程 output="Output/bin/app.rv32"、object_output="Output/obj/"，链接器写
// Output/bin/map.txt。旧版把 `**/Output/bin/**` 等 glob **成对**写进用户级
// files.watcherExclude 与 search.exclude ⇒ 内置搜索（Ctrl+Shift+F）搜不到 map.txt。
//
// 修复约束（回归点）：
//  1. 扩展**绝不再向 search.exclude 追加**条目（只允许删除）；
//  2. files.watcherExclude 的宽 glob 必须保留（构建期监视防护，性能不能回退）；
//  3. 旧版成对写入的条目在升级后一次性清理，且可撤销；
//  4. 单边存在的条目（疑似用户手工配置）一律保留；
//  5. 清理只跑一次（globalState 门控），重复激活零写入。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { activate } = require('./_harness/extensionActivation');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log(`FAIL ${name}  got=${JSON.stringify(got)}${want !== undefined ? ' want=' + JSON.stringify(want) : ''}`); }
}

/** 旧版自动写入的 7 条（现场 settings.json 原文） */
const LEGACY = [
  '**/Output/obj/**', '**/.deps/**', '**/Output/bin/**',
  '**/obj/Debug/**', '**/bin/Debug/**', '**/obj/Release/**', '**/bin/Release/**',
];
/** 用户自己的排除项：必须原样保留 */
const USER_WATCHER = { '**/node_modules/**': true };
const USER_SEARCH = { '**/node_modules/**': true, '**/only-search/**': true };

const FLAG = 'codeblocks.searchExcludeLegacyCleanup.v1';

function makeProject(dir) {
  const cbp = path.join(dir, 'app.cbp');
  fs.writeFileSync(cbp, `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<CodeBlocks_project_file>
\t<FileVersion major="1" minor="6" />
\t<Project>
\t\t<Option title="app" />
\t\t<Option compiler="gcc" />
\t\t<Build>
\t\t\t<Target title="Debug">
\t\t\t\t<Option output="Output/bin/app.rv32" prefix_auto="1" extension_auto="0" />
\t\t\t\t<Option object_output="Output/obj/" />
\t\t\t\t<Option type="1" />
\t\t\t\t<Option compiler="gcc" />
\t\t\t</Target>
\t\t</Build>
\t\t<Unit filename="main.c" />
\t</Project>
</CodeBlock_project_file>
`, 'utf-8');
  fs.writeFileSync(path.join(dir, 'main.c'), 'int main(void) { return 0; }\n', 'utf-8');
  return cbp;
}

/** 收集某设置键的所有写入值 */
const valuesOf = (updates, key) => updates.filter((u) => u.key === key).map((u) => u.value);

(async () => {
  // ---------- 1. 升级迁移：清旧 search 条目、保留 watcher 防护 ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-searchexcl-'));
    const cbp = makeProject(dir);
    const watcherGlobal = { ...USER_WATCHER };
    const searchGlobal = { ...USER_SEARCH };
    for (const g of LEGACY) { watcherGlobal[g] = true; searchGlobal[g] = true; }

    const app = await activate({
      tmpDir: dir,
      findFilesResult: [cbp],
      inspect: {
        'files.watcherExclude': { key: 'files.watcherExclude', defaultValue: {}, globalValue: watcherGlobal },
        'search.exclude': { key: 'search.exclude', defaultValue: {}, globalValue: searchGlobal },
      },
    });
    // 迁移是 fire-and-forget（activate 不阻塞），等微任务/定时器跑完
    await new Promise((r) => setTimeout(r, 60));
    try {
      const updates = app.configUpdates || [];
      const searchWrites = valuesOf(updates, 'search.exclude');
      const watcherWrites = valuesOf(updates, 'files.watcherExclude');

      check('A1 迁移确实清理了 search.exclude（至少一次写入）', searchWrites.length > 0, searchWrites);

      const lastSearch = searchWrites[searchWrites.length - 1] || {};
      check('A2 旧版 7 条全部从 search.exclude 移除',
        LEGACY.every((g) => lastSearch[g] === undefined), lastSearch);
      check('A3 用户自己的 search 排除项原样保留',
        lastSearch['**/node_modules/**'] === true && lastSearch['**/only-search/**'] === true, lastSearch);

      // 核心：任何一次 search.exclude 写入都不得新增旧版之外的键（只允许「删」）
      const addedKeys = new Set();
      for (const v of searchWrites) {
        if (!v || typeof v !== 'object') continue;
        for (const k of Object.keys(v)) addedKeys.add(k);
      }
      check('A4 没有任何自动追加（写入集合 ⊆ 原有键）',
        [...addedKeys].every((k) => k in searchGlobal), [...addedKeys]);

      check('A5 files.watcherExclude 未被改写（构建期监视防护保持不变）',
        watcherWrites.length === 0, watcherWrites);

      check('A6 迁移已经执行过（globalState 门控已置位）', app.ctx.globalState.get(FLAG) === true, app.ctx.globalState.get(FLAG));
      check('A7 迁移通知已给出（含 map.txt 例子）',
        (app.mock.infos || []).some((m) => /map\.txt/.test(String(m))), app.mock.infos);
      check('A8 诊断命令已注册', app.has('codeblocks.checkSearchExclusions'), null);
    } finally {
      await app.deactivate().catch(() => undefined);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- 2. 门控：重复激活零写入 ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-searchexcl2-'));
    const cbp = makeProject(dir);
    const watcherGlobal = { ...USER_WATCHER };
    const searchGlobal = { ...USER_SEARCH };
    for (const g of LEGACY) { watcherGlobal[g] = true; searchGlobal[g] = true; }

    const app = await activate({
      tmpDir: dir,
      findFilesResult: [cbp],
      globalState: { [FLAG]: true },
      inspect: {
        'files.watcherExclude': { key: 'files.watcherExclude', defaultValue: {}, globalValue: watcherGlobal },
        'search.exclude': { key: 'search.exclude', defaultValue: {}, globalValue: searchGlobal },
      },
    });
    await new Promise((r) => setTimeout(r, 60));
    try {
      const updates = app.configUpdates || [];
      check('B1 门控生效：不再写 search.exclude',
        valuesOf(updates, 'search.exclude').length === 0, valuesOf(updates, 'search.exclude'));
      check('B2 门控生效：也不写 files.watcherExclude（条目已存在）',
        valuesOf(updates, 'files.watcherExclude').length === 0, valuesOf(updates, 'files.watcherExclude'));
    } finally {
      await app.deactivate().catch(() => undefined);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- 3. 单边条目（仅 search，无 watcher 配对）不自动删 ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-searchexcl3-'));
    const cbp = makeProject(dir);
    // 工程输出目录之外的旧形状条目：只存在于 search.exclude（用户可能手工写的）
    const searchGlobal = { '**/build-logs/**': true, '**/output-archive/**': true };

    const app = await activate({
      tmpDir: dir,
      findFilesResult: [cbp],
      inspect: {
        'files.watcherExclude': { key: 'files.watcherExclude', defaultValue: {}, globalValue: {} },
        'search.exclude': { key: 'search.exclude', defaultValue: {}, globalValue: searchGlobal },
      },
    });
    await new Promise((r) => setTimeout(r, 60));
    try {
      const updates = app.configUpdates || [];
      check('C1 单边条目不被自动删除（无 search 写入）',
        valuesOf(updates, 'search.exclude').length === 0, valuesOf(updates, 'search.exclude'));
    } finally {
      await app.deactivate().catch(() => undefined);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n搜索排除项迁移回归: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('搜索排除项迁移回归异常: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
