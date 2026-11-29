/*
 * 虚拟化挂载 / 远页问题定位 / 从后页打印 的专项核对
 *
 * 覆盖需求：
 *  I. 槽位与 A5 等尺寸：全部槽位（含未挂载）高度 == A5 高度，
 *     整稿滚动范围与“全部挂载”时一致；
 *  II. 只挂载可见页及前后各至多 1 页；滚动时挂载页数随之变化；
 *  III. 问题列表面板列出整稿超限行（含尚未挂载的远页），点击可跳转到
 *       未挂载页并标出目标行；
 *  IV. 横向 / 纵向超限都停用打印；
 *  V. 可打印时滚到后页再打印：beforeprint 自动挂载整稿，PDF 按预览
 *     页界与顺序输出全部页；afterprint 回到原滚动位置并恢复窗口挂载。
 */

const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { PDFDocument } = require("pdf-lib");

const BASE = process.env.BASE_URL || "http://127.0.0.1:8000";
const SHOT_DIR = process.env.SHOT_DIR || "/tmp/shots-virt";
const PDF_PATH = process.env.PDF_PATH || "/tmp/virt-handout.pdf";

fs.mkdirSync(SHOT_DIR, { recursive: true });

let failures = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log("  ✅ " + name);
  } else {
    failures++;
    console.error("  ❌ " + name + (extra !== undefined ? " :: " + JSON.stringify(extra) : ""));
  }
}
function section(t) { console.log("\n=== " + t + " ==="); }

async function setText(page, text) {
  await page.fill("#source-input", text);
  await page.waitForTimeout(220);
  return page.evaluate(() => window.__paginationDebug);
}

async function getDebug(page) {
  await page.evaluate(() => window.__paginateApp.runNow());
  await page.waitForTimeout(60);
  return page.evaluate(() => window.__paginationDebug);
}

function longHandoutText(paragraphs) {
  const lines = [];
  for (let i = 1; i <= paragraphs; i++) {
    lines.push(
      `第${i}段：社区夜校的大字讲义试排文字，学员翻到任何一页都能在页底看到本页脚注。同一条编号会在多段里重复出现。[^1]`
    );
    if (i % 7 === 0) lines.push("");
  }
  lines.push("最后一段引用另一条脚注。[^2]");
  return lines.join("\n");
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { failures++; console.error("  ❌ 页面 JS 错误:", e.message); });
  page.on("console", (m) => { if (m.type() === "error") console.error("  [browser console.error]", m.text()); });

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("#pages .page-slot", { timeout: 8000 });
  await page.waitForTimeout(400);

  // ---------------------------------------------------------------
  section("I. 等尺寸槽位 + 滚动范围保留");
  const crossLines = [];
  for (let i = 1; i <= 60; i++) {
    crossLines.push(
      `第${i}段：社区夜校的大字讲义试排文字，学员翻到任何一页都能在页底看到本页脚注。同一条编号会在多段里重复出现。[^1]`
    );
    if (i % 7 === 0) crossLines.push("");
  }
  const longText = crossLines.join("\n");
  await setText(page, longText);
  await page.fill('.note-field[data-id="1"] textarea', "这是编号一的脚注，内容中等长度，用来观察跨页时各页页底是否分别排出、且同页只排一次。");
  await page.waitForTimeout(220);
  let dbg = await getDebug(page);
  console.log("  长讲义:", dbg.pageCount, "页 /", dbg.lineCount, "视觉行");
  check("长讲义页数足够多（>=10 页）", dbg.pageCount >= 10, dbg.pageCount);

  const geometry = await page.evaluate(() => {
    const app = window.__paginateApp;
    const slots = app.getSlots();
    const a5 = document.getElementById("a5-ruler").getBoundingClientRect();
    const slotRects = Array.from(slots).map((s) => {
      const r = s.getBoundingClientRect();
      return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
    });
    const pane = app.getPreviewPane();
    return {
      a5: { w: Math.round(a5.width * 100) / 100, h: Math.round(a5.height * 100) / 100 },
      slotRects,
      scrollHeightVirtual: pane.scrollHeight,
      placeholderCount: document.querySelectorAll("#pages .page-placeholder").length,
      mounted: app.getMountedPageIndexes(),
    };
  });

  const allSlotsA5 = geometry.slotRects.every(
    (r) => Math.abs(r.h - geometry.a5.h) <= 1.5 && Math.abs(r.w - geometry.a5.w) <= 1.5
  );
  check("每个槽位（含未挂载占位）都与 A5 严格等尺寸", allSlotsA5,
    { a5: geometry.a5, first: geometry.slotRects[0], last: geometry.slotRects.at(-1) });
  check("未挂载槽位由占位符撑住",
    geometry.placeholderCount === dbg.pageCount - geometry.mounted.length,
    { placeholders: geometry.placeholderCount, mounted: geometry.mounted.length });

  // 对照：全部挂载后的滚动高度应与虚拟化时相同（gap 相同、页高相同）
  const allMounted = await page.evaluate(() => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    const before = pane.scrollHeight;
    app.mountAllPages();
    const after = pane.scrollHeight;
    return { before, after, mounted: app.getMountedPageIndexes().length, total: app.getSlots().length };
  });
  check("全挂载后滚动高度与虚拟化时完全一致",
    Math.abs(allMounted.before - allMounted.after) <= 1, allMounted);
  check("全挂载覆盖全部页", allMounted.mounted === allMounted.total, allMounted);

  // ---------------------------------------------------------------
  section("II. 初始只挂可见页±1；滚动时挂载集合随之变化且数量受限");
  // 回到顶部并恢复窗口挂载
  await page.evaluate(() => {
    const pane = window.__paginateApp.getPreviewPane();
    pane.scrollTop = 0;
    window.__paginateApp.leavePrintMode();
    window.__paginateApp.updateVirtualization();
  });
  await page.waitForTimeout(150);
  const topState = await page.evaluate(() => ({
    mounted: window.__paginateApp.getMountedPageIndexes(),
    visible: (() => {
      const slots = window.__paginateApp.getSlots();
      const pane = window.__paginateApp.getPreviewPane();
      const pr = pane.getBoundingClientRect();
      const vis = [];
      slots.forEach((s, i) => {
        const r = s.getBoundingClientRect();
        if (r.bottom >= pr.top && r.top <= pr.bottom) vis.push(i);
      });
      return vis;
    })(),
  }));
  console.log("  顶部可见页:", topState.visible, " 挂载页:", topState.mounted);
  check("顶部初始挂载集合 == 可见页 ∪ 前后各1页",
    topState.mounted.length === topState.visible.length + 1 &&
    topState.mounted[0] === 0 &&
    topState.mounted.at(-1) === topState.visible.at(-1) + 1,
    topState);
  check("初始挂载页数远小于总页数", topState.mounted.length < dbg.pageCount / 2,
    { mounted: topState.mounted.length, total: dbg.pageCount });

  // 滚到中间
  const midInfo = await page.evaluate(async () => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    pane.scrollTop = Math.floor(pane.scrollHeight * 0.5);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const slots = app.getSlots();
    const pr = pane.getBoundingClientRect();
    const vis = [];
    slots.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      if (r.bottom >= pr.top && r.top <= pr.bottom) vis.push(i);
    });
    return { mounted: app.getMountedPageIndexes(), visible: vis, scrollTop: pane.scrollTop };
  });
  console.log("  中部可见页:", midInfo.visible, " 挂载页:", midInfo.mounted);
  const expectedLo = Math.max(0, midInfo.visible[0] - 1);
  const expectedHi = Math.min(dbg.pageCount - 1, midInfo.visible.at(-1) + 1);
  check("滚到中部后挂载集合 == 可见页 ∪ 前后各1页",
    midInfo.mounted.length === expectedHi - expectedLo + 1 &&
    midInfo.mounted[0] === expectedLo && midInfo.mounted.at(-1) === expectedHi,
    midInfo);
  check("中部挂载页数仍远小于总页数（挂载受窗口约束）",
    midInfo.mounted.length <= midInfo.visible.length + 2 && midInfo.mounted.length < dbg.pageCount / 2,
    { mounted: midInfo.mounted.length, total: dbg.pageCount });
  check("顶部页已按窗口卸载", !midInfo.mounted.includes(0), midInfo.mounted);

  // 滚到底部
  const bottomInfo = await page.evaluate(async () => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    pane.scrollTop = pane.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {
      mounted: app.getMountedPageIndexes(),
      scrollTop: pane.scrollTop,
      maxScroll: pane.scrollHeight - pane.clientHeight,
      total: app.getSlots().length,
    };
  });
  console.log("  底部挂载页:", bottomInfo.mounted);
  check("滚到底部后最后一页已挂载", bottomInfo.mounted.includes(bottomInfo.total - 1), bottomInfo);
  check("滚动位置可到底", Math.abs(bottomInfo.scrollTop - bottomInfo.maxScroll) <= 2, bottomInfo);
  await page.screenshot({ path: path.join(SHOT_DIR, "scrolled-bottom.png") });

  // ---------------------------------------------------------------
  section("III. 远页纵向超限：问题列整稿条目，点击跳到未挂载页并标出");
  // 构造：前 30 段正常，第 31 段拖一条超长脚注 → 超限行落在远离顶部的页
  const farLines = [];
  for (let i = 1; i <= 30; i++) {
    farLines.push(`第${i}段：社区夜校大字讲义的普通段落，用来把问题行推到远离预览顶部的页面。[^1]`);
    if (i % 7 === 0) farLines.push("");
  }
  farLines.push("这是一行本身很短、但拖着一条超长脚注的远页测试行。[^9]");
  const farText = farLines.join("\n");
  await setText(page, farText);
  await page.fill('.note-field[data-id="1"] textarea', "编号一的普通脚注，短一些。");
  const longNote = "超长脚注内容。".repeat(180);
  await page.waitForSelector('.note-field[data-id="9"] textarea');
  await page.fill('.note-field[data-id="9"] textarea', longNote);
  await page.waitForTimeout(220);
  dbg = await getDebug(page);
  check("纵向问题恰好 1 个", dbg.verticalIssues.length === 1, dbg.verticalIssues);
  const badLine = dbg.verticalIssues[0].lineIndex;
  const badPage = await page.evaluate((li) => window.__paginateApp.getLineToPage()[li], badLine);
  console.log("  超限行:", badLine, " 所在页(0基):", badPage, " 总页数:", dbg.pageCount);
  check("超限行落在远离顶部的远页（>=4）", badPage >= 4, { badPage });

  // 回顶部，确保问题页当前未挂载
  await page.evaluate(() => {
    const pane = window.__paginateApp.getPreviewPane();
    pane.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__paginateApp.updateVirtualization());
  const beforeLocate = await page.evaluate((bp) => ({
    mounted: window.__paginateApp.getMountedPageIndexes(),
    targetMounted: window.__paginateApp.isPageMounted(bp),
    issueItems: document.querySelectorAll("#issues-list .issue-item").length,
  }), badPage);
  check("问题面板列出整稿超限行", beforeLocate.issueItems >= 1, beforeLocate);
  check("定位前问题页确实尚未挂载", beforeLocate.targetMounted === false, beforeLocate);

  // 点击问题面板的定位按钮
  await page.click("#issues-list .issue-item button");
  await page.waitForTimeout(1200); // 等平滑滚动 + 闪烁动画开始
  const afterLocate = await page.evaluate((bp) => {
    const app = window.__paginateApp;
    const slot = app.getSlots()[bp];
    const r = slot.getBoundingClientRect();
    const pane = app.getPreviewPane().getBoundingClientRect();
    const lineEl = slot.querySelector(".body-line.line-flash, .body-line.line-bad");
    const lineRect = lineEl ? lineEl.getBoundingClientRect() : null;
    return {
      targetMounted: app.isPageMounted(bp),
      slotIntersects: r.bottom >= pane.top && r.top <= pane.bottom,
      lineInView: lineRect ? lineRect.top >= pane.top && lineRect.bottom <= pane.bottom : false,
      hasFlash: !!slot.querySelector(".body-line.line-flash"),
      hasBad: !!slot.querySelector(".body-line.line-bad"),
    };
  }, badPage);
  check("点击后未挂载的问题页被挂载", afterLocate.targetMounted === true, afterLocate);
  check("问题页进入预览视口（与视口相交）", afterLocate.slotIntersects, afterLocate);
  check("目标行在视口内且带高亮标出", afterLocate.lineInView && (afterLocate.hasFlash || afterLocate.hasBad), afterLocate);
  await page.screenshot({ path: path.join(SHOT_DIR, "far-issue-located.png") });

  // 纵向超限必须停用打印
  const printDisabledV = await page.$eval("#print-btn", (b) => b.disabled);
  const blockedV = await page.$eval("body", (b) => b.classList.contains("print-blocked"));
  check("纵向超限：打印按钮停用", printDisabledV === true);
  check("纵向超限：body 带 print-blocked（菜单打印也被拦）", blockedV === true);

  // ---------------------------------------------------------------
  section("IV. 横向超限同样列入问题并停用打印");
  // 不可断的超长脚注标记（.fn-ref 为 nowrap）会让所在视觉整行宽于 A5 正文区。
  // 前面放足够多普通段落，让超限行落在尚未挂载的远页。
  const hLines = [];
  for (let i = 1; i <= 30; i++) {
    hLines.push(`第${i}段：社区夜校大字讲义的普通段落，用来把横向超限行推到远页。[^1]`);
    if (i % 7 === 0) hLines.push("");
  }
  hLines.push("这一行拖着一个编号特别长、不可断行的脚注标记 [^" + "b".repeat(300) + "] 结尾。");
  const hText = hLines.join("\n");
  await setText(page, hText);
  await page.waitForTimeout(220);
  dbg = await getDebug(page);
  check("检测到横向超限行", dbg.horizontalIssues.length >= 1, dbg.horizontalIssues);
  check("横向问题也进入问题面板",
    (await page.$$eval("#issues-list .issue-item", (e) => e.length)) >= 1);
  const printDisabledH = await page.$eval("#print-btn", (b) => b.disabled);
  const blockedH = await page.$eval("body", (b) => b.classList.contains("print-blocked"));
  check("横向超限：打印按钮停用", printDisabledH === true);
  check("横向超限：body 带 print-blocked", blockedH === true);
  // 横向问题也能定位（其页可能未挂载）
  const hLine = dbg.horizontalIssues[0].lineIndex;
  const hPage = await page.evaluate((li) => window.__paginateApp.getLineToPage()[li], hLine);
  check("横向超限行同样落在远页（>=4）", hPage >= 4, { hLine, hPage });
  await page.evaluate(() => {
    window.__paginateApp.getPreviewPane().scrollTop = 0;
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__paginateApp.updateVirtualization());
  const hBefore = await page.evaluate((hp) => window.__paginateApp.isPageMounted(hp), hPage);
  check("定位前横向问题页尚未挂载", hBefore === false);
  await page.click("#issues-list .issue-item button");
  await page.waitForTimeout(1200);
  const hLocated = await page.evaluate((hp) => {
    const slot = window.__paginateApp.getSlots()[hp];
    const lineEl = slot.querySelector(".body-line.line-flash");
    const pane = window.__paginateApp.getPreviewPane().getBoundingClientRect();
    const r = lineEl ? lineEl.getBoundingClientRect() : null;
    return {
      mounted: window.__paginateApp.isPageMounted(hp),
      flash: !!lineEl,
      lineInView: r ? r.top >= pane.top && r.bottom <= pane.bottom : false,
    };
  }, hPage);
  check("横向问题点击后目标页挂载、目标行高亮且进入视口",
    hLocated.mounted && hLocated.flash && hLocated.lineInView, hLocated);
  await page.screenshot({ path: path.join(SHOT_DIR, "horizontal-issue-located.png") });

  // ---------------------------------------------------------------
  section("V. 滚到后页再打印：全稿按预览页界/顺序输出，结束后恢复滚动与挂载");
  // 恢复为可打印的长讲义
  await setText(page, longText);
  await page.fill('.note-field[data-id="1"] textarea', "这是编号一的脚注，内容中等长度，用来观察跨页时各页页底是否分别排出、且同页只排一次。");
  await page.waitForTimeout(220);
  dbg = await getDebug(page);
  check("恢复后无任何阻断问题",
    dbg.verticalIssues.length === 0 && dbg.horizontalIssues.length === 0, dbg);
  const printEnabled = await page.$eval("#print-btn", (b) => b.disabled === false);
  check("可打印状态按钮启用", printEnabled);

  // 滚到靠近底部的后页，记录滚动位置
  const prePrint = await page.evaluate(async () => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    pane.scrollTop = Math.floor(pane.scrollHeight * 0.8);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {
      scrollTop: pane.scrollTop,
      mounted: app.getMountedPageIndexes(),
      total: app.getSlots().length,
    };
  });
  console.log("  打印前滚动位置:", prePrint.scrollTop, " 挂载页数:", prePrint.mounted.length, "/", prePrint.total);
  check("打印前只有窗口附近少量页挂载", prePrint.mounted.length < prePrint.total, prePrint);

  // 出 PDF。真实浏览器中 window.print() 会自动触发 beforeprint/afterprint；
  // Playwright 的 emulateMedia 不派发这两个事件，因此这里显式驱动同一套
  // 生命周期函数（页面按钮路径调用的正是它们），与真实行为等价。
  await page.evaluate(() => window.__paginateApp.enterPrintMode());
  await page.emulateMedia({ media: "print" });
  await page.waitForTimeout(200);
  const duringPrint = await page.evaluate(() => {
    const app = window.__paginateApp;
    const slots = app.getSlots();
    // 打印媒体下槽位 display:contents；直接数真实 .page
    const pageNodes = document.querySelectorAll("#pages .page-slot > .page").length;
    const placeholders = document.querySelectorAll("#pages .page-placeholder").length;
    return {
      mounted: app.getMountedPageIndexes().length,
      total: slots.length,
      pageNodes,
      placeholders,
      bodyPrinting: document.body.classList.contains("printing"),
    };
  });
  check("beforeprint 已挂载整份讲义", duringPrint.mounted === duringPrint.total, duringPrint);
  check("打印 DOM 中无占位符、真实页数 == 预览页数",
    duringPrint.placeholders === 0 && duringPrint.pageNodes === dbg.pageCount, duringPrint);

  // 顺序核对：每个槽位内 .page 的 data-page-index 与槽位一致
  const orderOk = await page.evaluate(() => {
    const slots = document.querySelectorAll("#pages .page-slot");
    return Array.from(slots).every((slot, i) => {
      const pg = slot.querySelector(":scope > .page");
      return pg && Number(pg.dataset.pageIndex) === i;
    });
  });
  check("打印 DOM 页序与预览页界一致（槽位 i 内是第 i+1 页）", orderOk);

  await page.pdf({ path: PDF_PATH, preferCSSPageSize: true, printBackground: true });
  const pdf = await PDFDocument.load(fs.readFileSync(PDF_PATH));
  const pdfPageCount = pdf.getPageCount();
  const p0 = pdf.getPage(0);
  const size = p0.getSize();
  check("从后页打印的 PDF 仍输出整份讲义（页数 == 预览页数）",
    pdfPageCount === dbg.pageCount, { pdf: pdfPageCount, preview: dbg.pageCount });
  check("PDF 纸张为 A5", Math.abs(size.width - 420) < 2 && Math.abs(size.height - 595) < 2,
    { w: size.width, h: size.height });

  // 模拟用户在打印对话框点“取消 / 完成”：先回 screen 媒体，再走 afterprint
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.__paginateApp.leavePrintMode());
  await page.waitForTimeout(300);
  const afterPrint = await page.evaluate(() => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    return {
      scrollTop: pane.scrollTop,
      mounted: app.getMountedPageIndexes(),
      total: app.getSlots().length,
      printing: document.body.classList.contains("printing"),
    };
  });
  console.log("  打印后滚动位置:", afterPrint.scrollTop, " 挂载页数:", afterPrint.mounted.length, "/", afterPrint.total);
  check("afterprint 回到原滚动位置", Math.abs(afterPrint.scrollTop - prePrint.scrollTop) <= 2,
    { after: afterPrint.scrollTop, before: prePrint.scrollTop });
  check("afterprint 恢复按可见范围挂载（卸载远页）",
    afterPrint.mounted.length < afterPrint.total && afterPrint.mounted.length <= prePrint.mounted.length + 2,
    afterPrint);
  check("afterprint 退出打印模式", afterPrint.printing === false);

  // 真实事件路径：page.pdf() 会派发 beforeprint/afterprint（此时媒体保持默认 screen）
  const eventPath = await page.evaluate(async () => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    pane.scrollTop = Math.floor(pane.scrollHeight * 0.3);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const before = pane.scrollTop;
    window.dispatchEvent(new Event("beforeprint"));
    const allMounted = app.getMountedPageIndexes().length === app.getSlots().length;
    window.dispatchEvent(new Event("afterprint"));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { allMounted, restoredTop: pane.scrollTop, before, mountedAfter: app.getMountedPageIndexes().length };
  });
  check("beforeprint/afterprint 事件路径：打印前全挂载、结束后还原滚动并恢复窗口挂载",
    eventPath.allMounted &&
    Math.abs(eventPath.restoredTop - eventPath.before) <= 2 &&
    eventPath.mountedAfter < dbg.pageCount,
    eventPath);

  // 手动取消场景：直接调用 enterPrintMode/leavePrintMode（模拟对话框取消也会走 afterprint）
  const cancelCase = await page.evaluate(async () => {
    const app = window.__paginateApp;
    const pane = app.getPreviewPane();
    const before = pane.scrollTop;
    app.enterPrintMode();
    const allMountedDuring = app.getMountedPageIndexes().length === app.getSlots().length;
    app.leavePrintMode();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { allMountedDuring, restoredTop: pane.scrollTop, before };
  });
  check("模拟取消：打印前全挂载、取消后滚动位置还原",
    cancelCase.allMountedDuring && Math.abs(cancelCase.restoredTop - cancelCase.before) <= 2, cancelCase);

  await browser.close();

  console.log("\n========================================");
  if (failures === 0) {
    console.log("虚拟化专项核对全部通过 ✅  截图: " + SHOT_DIR + "  PDF: " + PDF_PATH);
  } else {
    console.error("共有 " + failures + " 项核对失败 ❌");
    process.exitCode = 1;
  }
})().catch((e) => {
  console.error("验证脚本异常：", e);
  process.exit(2);
});
