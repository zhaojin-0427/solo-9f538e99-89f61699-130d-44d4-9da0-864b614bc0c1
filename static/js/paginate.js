/* ============================================================
 * 夜校大字讲义排版台 —— 真实换行测量 + 贪心整行分页引擎
 *
 * 思路：
 * 1. 把纯文本按源码换行切成“源行”，每个字符包成 inline <span>，
 *    [^编号] 包成 <sup class="fn-ref">。字符 span 不改变浏览器
 *    的换行结果（已在 Chromium 实测验证）。
 * 2. 在与真实 A5 页同宽同样式的离屏测量台里，读取每个字符 span
 *    的 getBoundingClientRect().top，按行聚类，得到浏览器真实
 *    排出的“视觉整行”，并确定每行包含哪些脚注编号。
 * 3. 逐页贪心：按顺序逐行加入，每次都真实渲染“正文行 + 本页
 *    去重后的脚注 + 页脚”，测量自适应高度是否超过 A5。一旦加
 *    下一行超高，当前页即为能放入最多连续整行的一页。
 * 4. 空白页也放不下的行 → 记为阻断问题，UI 标红并停用打印。
 * 5. 预览 / 打印是同一批 .page DOM，打印 CSS 只隐藏编辑区，
 *    因此打印分页与预览天然一致。
 * ============================================================ */

(function () {
  "use strict";

  /** 脚注标记：[^1]、[^note-a] 等，编号不含 ] 与换行 */
  const REF_SOURCE = "\\[\\^([^\\]\\r\\n]+)\\]";

  /** 高度判定容差（px）。getBoundingClientRect 为浮点，给 1px 余量。 */
  const FIT_TOLERANCE_PX = 1;

  /** 横向判定容差（px）。只容忍亚像素取整，真正超宽（如不可断行的长标记）才算。 */
  const OVERFLOW_TOLERANCE_PX = 2;

  /** 可见范围前后各多挂一页（至多一页），让滚动时邻页已就绪。 */
  const MOUNT_MARGIN_PAGES = 1;

  const STORAGE_KEY = "nightschool-handout-v1";

  // ---------------- DOM 句柄 ----------------

  const sourceInput = document.getElementById("source-input");
  const noteFieldsEl = document.getElementById("note-fields");
  const noteEmptyHint = document.getElementById("note-empty-hint");
  const fontSizeInput = document.getElementById("font-size");
  const fontSizeValue = document.getElementById("font-size-value");
  const printBtn = document.getElementById("print-btn");
  const repaginateBtn = document.getElementById("repaginate-btn");
  const loadSampleBtn = document.getElementById("load-sample-btn");
  const clearBtn = document.getElementById("clear-btn");
  const statusPill = document.getElementById("status-pill");
  const pagesEl = document.getElementById("pages");
  const previewScroll = document.getElementById("preview-scroll");
  const pageNav = document.getElementById("page-nav");
  const prevPageBtn = document.getElementById("prev-page");
  const nextPageBtn = document.getElementById("next-page");
  const pageIndicator = document.getElementById("page-indicator");
  const previewEmpty = document.getElementById("preview-empty");
  const issuesCard = document.getElementById("issues-card");
  const issuesList = document.getElementById("issues-list");

  const measurePage = document.getElementById("measure-page");
  const measureBody = document.getElementById("measure-body");
  // 测量时 #measure-body 同时充当“字符化换行镜像”和“试排容器”
  const mirrorBody = measureBody;
  const measureFootnotes = document.getElementById("measure-footnotes");
  const a5Ruler = document.getElementById("a5-ruler");
  const pageTemplate = document.getElementById("tpl-page");

  // ---------------- 示例讲义 ----------------

  const SAMPLE_TEXT = [
    "各位叔叔阿姨晚上好，欢迎来到社区夜校“智能手机实用课”第三讲。今天我们一起练习怎么用手机挂号、看新闻，以及识破常见的诈骗短信。[^1]",
    "",
    "先说说为什么要开这门课。根据统计，我国六十岁以上的网民已经超过一亿五千万，但还有很多长辈在扫码、支付、就医挂号时遇到困难。[^2] 学会这些操作，不是为了赶时髦，而是让日常生活更方便、更安全。",
    "",
    "第一步，我们把字体调大。打开“设置”，找到“显示与亮度”，点“字体大小”，拖动滑块到自己看着清楚的位置。今天讲义也统一用了大字排版，大家翻到哪一页，低头就能在本页底部看到这一页词语的注释。",
    "",
    "第二步，练习线上挂号。打开医院的公众号或者政务服务软件，选择“预约挂号”，再选科室、医生和时间。收到预约成功的短信后，按提示时间到医院，在自助机上取号即可。具体步骤也可以请子女帮忙把流程截图存到相册。[^4]",
    "",
    "第三步，也是最重要的安全课。凡是收到“中奖、退税、涉案、安全账户”这类字眼的短信和电话，一律先停下来，不要转账，不要告诉对方验证码。[^3] 拿不准的时候，先挂断，再打给社区的反诈宣传员，或者直接拨打一一〇核实。",
    "",
    "我们来回顾一下今天的三句话：字小就去设置里调大；挂号认准医院官方渠道；谈到钱和验证码就要格外小心。[^1] 下节课我们学习怎么用手机交水电费和出示公交码，请大家带上手机，提前充好电。",
    "",
    "课后作业：在手机上把字体调到自己最舒服的大小；在家人陪同下完成一次模拟挂号；把班级整理的防骗清单读给一位老朋友听。[^3] 谢谢大家，我们下周三晚上七点再见。[^1]",
  ].join("\n");

  const SAMPLE_NOTES = {
    "1": "工业和信息化部：《互联网应用适老化及无障碍改造专项行动方案》，2020 年。讲义中多处引用同一条文件，同一页只在页底排一次。",
    "2": "中国互联网络信息中心：《第53次中国互联网络发展状况统计报告》，2024 年。",
    "3": "社区夜校智能手机课教研组：《常见养老诈骗话术与应对清单》，2025 年整理，可在班级共享文件夹领取。",
    "4": "参见国务院办公厅：《关于切实解决老年人运用智能技术困难的实施方案》，2020 年。",
  };

  // ---------------- 应用状态 ----------------

  const state = {
    text: SAMPLE_TEXT,
    notes: Object.assign({}, SAMPLE_NOTES),
    fontSizePt: 18,
  };

  /** 最近一次分页结果，供按钮定位与自动化测试读取 */
  let lastResult = null;
  let lastLines = [];
  let lastHorizontalIssues = [];
  let runHandle = 0;

  /**
   * 调试计数：试排次数（trialHeight）与换行测量次数（measureLines）。
   * 用于核对“翻页 / 跳转 / 滚动挂载不再测量、不再试排”。
   */
  let trialCount = 0;
  let measureCount = 0;

  // ============================================================
  // 持久化
  // ============================================================

  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (typeof saved.text === "string") state.text = saved.text;
      if (saved.notes && typeof saved.notes === "object") state.notes = saved.notes;
      const size = Number(saved.fontSizePt);
      if (Number.isFinite(size) && size >= 12 && size <= 32) state.fontSizePt = size;
    } catch (err) {
      console.warn("读取本地草稿失败：", err);
    }
  }

  function persist() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          text: state.text,
          notes: state.notes,
          fontSizePt: state.fontSizePt,
        })
      );
    } catch (err) {
      console.warn("保存本地草稿失败：", err);
    }
  }

  // ============================================================
  // 解析
  // ============================================================

  /** 脚注编号归一化：去掉编号外侧空白（[^ 1 ] 与 [^1] 视为同一个） */
  function normId(id) {
    return String(id).trim();
  }

  /** 按出现顺序返回正文里引用过的全部脚注编号（去重） */
  function extractIds(text) {
    const re = new RegExp(REF_SOURCE, "g");
    const ids = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      const id = normId(m[1]);
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  // ============================================================
  // 第一步：构建字符化测量镜像，并枚举出浏览器真实视觉行
  // ============================================================

  /**
   * 把一条源码行（可能为 ""）字符化后挂到 mirrorBody。
   * 返回对应的 .mblock 元素。
   */
  function buildMirrorBlock(doc, lineText) {
    const block = doc.createElement("div");
    block.className = "mblock";

    const appendChars = (s) => {
      // for...of 按码点遍历，emoji / 扩展字符也不会被拆成代理对
      for (const ch of s) {
        const span = doc.createElement("span");
        span.className = "tok";
        span.textContent = ch;
        block.appendChild(span);
      }
    };

    if (lineText === "") {
      block.dataset.blank = "1";
      appendChars("\u00A0");
      mirrorBody.appendChild(block);
      return block;
    }

    let last = 0;
    const re = new RegExp(REF_SOURCE, "g");
    let m;
    while ((m = re.exec(lineText)) !== null) {
      appendChars(lineText.slice(last, m.index));
      const refId = normId(m[1]);
      const ref = doc.createElement("sup");
      ref.className = "fn-ref";
      ref.dataset.ref = refId;
      ref.textContent = refId;
      block.appendChild(ref);
      last = m.index + m[0].length;
    }
    appendChars(lineText.slice(last));

    mirrorBody.appendChild(block);
    return block;
  }

  /**
   * 读取一个 .mblock，把其中的字符 / 引用按真实纵向位置聚成视觉行。
   * 返回行描述符数组：
   *   { blank, items:[Node...], refIds:[id...], text:string }
   * 注意 items 中保存的是镜像里的原始节点，渲染时 cloneNode。
   */
  function enumerateBlock(block) {
    if (block.dataset.blank === "1") {
      return [
        {
          blank: true,
          items: [],
          refIds: [],
          text: "",
        },
      ];
    }

    const tokNodes = Array.from(block.querySelectorAll(".tok"));
    const bodyCs = getComputedStyle(measureBody);
    const lineHeightPx =
      parseFloat(bodyCs.lineHeight) ||
      parseFloat(bodyCs.fontSize) * 1.4;

    // ---- 由“字符行 top + 块总高”还原完整行带 ----
    // 只按字符 span 聚类会漏掉“整行只有脚注标记”的行，因此用
    // block 高度 / 行高推导真实行数，再按首行 top 算术展开。
    const blockRect = block.getBoundingClientRect();
    let firstTop = null;
    for (const tok of tokNodes) {
      const t = tok.getBoundingClientRect().top;
      if (firstTop === null || t < firstTop) firstTop = t;
    }
    if (firstTop === null) {
      // 整块只有脚注标记：用块顶代替（误差仅半行距，不影响就近归属）
      firstTop = blockRect.top;
    }

    let tokClusterCount = 0;
    let lastClusterTop = null;
    for (const tok of tokNodes) {
      const t = tok.getBoundingClientRect().top;
      if (lastClusterTop === null || Math.abs(t - lastClusterTop) > lineHeightPx * 0.5) {
        tokClusterCount += 1;
        lastClusterTop = t;
      }
    }

    const linesFromHeight = Math.max(1, Math.round(blockRect.height / lineHeightPx));
    const lineCount = Math.max(tokClusterCount, linesFromHeight, 1);

    /** 每个视觉行的参考 top（算术行带） */
    const bandTops = [];
    for (let k = 0; k < lineCount; k++) bandTops.push(firstTop + k * lineHeightPx);

    const nearestBand = (top) => {
      let best = 0;
      let bestDist = Infinity;
      bandTops.forEach((bt, i) => {
        const d = Math.abs(top - bt);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      return best;
    };

    const lines = bandTops.map(() => ({ blank: false, items: [], refIds: [], text: "" }));

    // ---- 按 DOM 顺序把字符与引用放进所属行，保证行内次序 ----
    for (const child of Array.from(block.children)) {
      if (child.classList.contains("tok")) {
        const idx = nearestBand(child.getBoundingClientRect().top);
        lines[idx].items.push(child);
        lines[idx].text += child.textContent;
      } else if (child.classList.contains("fn-ref")) {
        const idx = nearestBand(child.getBoundingClientRect().top);
        lines[idx].items.push(child);
        if (!lines[idx].refIds.includes(child.dataset.ref)) {
          lines[idx].refIds.push(child.dataset.ref);
        }
        lines[idx].text += `[^${child.dataset.ref}]`;
      }
    }

    // 算术行带可能多出“幽灵空行”；没有任何 item 的行带删除。
    // （真正的标记独占行已在上面分到 item，不会被删。）
    return lines.filter((l) => l.items.length > 0 || l.refIds.length > 0);
  }

  /** 完整执行第一步：纯文本 → 有序视觉行描述符 */
  function measureLines(text) {
    measureCount += 1;
    measureBody.replaceChildren();
    const sourceLines = text.replace(/\r\n?/g, "\n").split("\n");
    const descriptors = [];
    for (const line of sourceLines) {
      const block = buildMirrorBlock(document, line);
      const visualLines = enumerateBlock(block);
      for (const v of visualLines) descriptors.push(v);
    }
    return descriptors;
  }

  // ============================================================
  // 脚注渲染（测量台与真实页共用）
  // ============================================================

  function renderFootnotes(aside, ids) {
    aside.replaceChildren();
    if (!ids || ids.length === 0) {
      aside.classList.remove("has-notes");
      return;
    }
    aside.classList.add("has-notes");

    for (const id of ids) {
      const item = document.createElement("div");
      item.className = "fn-item";
      item.dataset.id = id;

      const marker = document.createElement("span");
      marker.className = "fn-marker";
      marker.textContent = id;

      const p = document.createElement("p");
      p.className = "fn-text";
      const value = state.notes[id] != null ? String(state.notes[id]) : "";
      p.textContent = value;
      if (value.trim() === "") p.classList.add("is-empty");

      item.appendChild(marker);
      item.appendChild(p);
      aside.appendChild(item);
    }
  }

  // ============================================================
  // 第二步：构造单行 DOM + 试排测高 + 贪心分页
  // ============================================================

  function buildLineElement(desc, globalIndex) {
    const lineEl = document.createElement("div");
    lineEl.className = "body-line" + (desc.blank ? " is-blank" : "");
    lineEl.dataset.lineIndex = String(globalIndex);

    if (desc.blank || desc.items.length === 0) {
      lineEl.textContent = "\u00A0";
      return lineEl;
    }
    for (const node of desc.items) {
      lineEl.appendChild(node.cloneNode(true));
    }
    return lineEl;
  }

  /**
   * 试排：把 lines[start..end) 放进测量页，脚注用 refIds，
   * 返回测量页 border-box 高度（px，自适应高度 = 所需最小高度）。
   */
  function trialHeight(lines, start, end, refIds) {
    trialCount += 1;
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      frag.appendChild(buildLineElement(lines[i], i));
    }
    measureBody.replaceChildren(frag);
    renderFootnotes(measureFootnotes, refIds);
    return measurePage.getBoundingClientRect().height;
  }

  function unionIds(a, b) {
    const out = a.slice();
    for (const id of b) if (!out.includes(id)) out.push(id);
    return out;
  }

  /** A5 纸高（px），每次分页重新读，防止字号 / 缩放变化 */
  function a5HeightPx() {
    return a5Ruler.getBoundingClientRect().height;
  }

  /**
   * 贪心分页。
   * 返回 { pages, issues }：
   *  page = { start, end, refOrder, invalidLine? }
   *  issue = { type:"vertical", lineIndex, pageIndex, refIds, heightPx, a5Px }
   */
  function paginate(lines) {
    const a5Px = a5HeightPx();
    const pages = [];
    const issues = [];

    let i = 0;
    while (i < lines.length) {
      const refOrder = [];
      let end = i;
      let reject = null;
      let acceptedHeightPx = null;

      // 逐行加入；高度关于“加入的行 / 脚注集合”单调不减，
      // 所以第一次失败处就是本页可容纳的最大连续前缀。
      while (end < lines.length) {
        const candidateIds = unionIds(refOrder, lines[end].refIds);
        const h = trialHeight(lines, i, end + 1, candidateIds);

        if (h <= a5Px + FIT_TOLERANCE_PX) {
          acceptedHeightPx = h;
          for (const id of lines[end].refIds) {
            if (!refOrder.includes(id)) refOrder.push(id);
          }
          end += 1;
        } else {
          reject = { index: end, heightPx: h, candidateIds: candidateIds.slice() };
          break;
        }
      }

      if (end === i) {
        // 连第一行（连同它引用的脚注）在空白 A5 页都超高
        const badIds = reject ? reject.candidateIds : lines[i].refIds.slice();
        const pageIndex = pages.length;
        issues.push({
          type: "vertical",
          lineIndex: i,
          pageIndex,
          refIds: badIds,
          heightPx: reject ? reject.heightPx : null,
          a5Px,
        });
        pages.push({
          start: i,
          end: i + 1,
          refOrder: badIds,
          invalidLine: i,
          rejectHeightPx: reject ? reject.heightPx : null,
        });
        i += 1;
      } else {
        pages.push({
          start: i,
          end,
          refOrder: refOrder.slice(),
          acceptedHeightPx,
          rejectHeightPx: reject ? reject.heightPx : null,
        });
        i = end;
      }
    }

    return { pages, issues, a5Px };
  }

  // ============================================================
  // 第三步：页槽（等尺寸占位）+ 按可见范围挂载真实 A5 页
  //
  // 长讲义可能有几十页。全部挂载会让 DOM 与脚注节点无限膨胀，
  // 因此只为每页建一个“与 A5 等尺寸”的页槽占位：滚动范围与整稿
  // 完全一致；只有预览窗口内可见的页（前后各多挂至多一页）才把
  // 已排好的正文行与脚注挂进 DOM。
  //
  // 挂载/卸载只是把预排结果搬进搬出：不重新换行、不试排、不改
  // 页界。因此翻页、跳转、滚动都不会触发再次测量。
  // ============================================================

  /** 当前文档的页槽元素（顺序即页序） */
  let slotEls = [];
  /** 已挂载真实 .page DOM 的页序号 */
  const mountedPages = new Set();

  /** 打印期间：全部页保持挂载，滚动监听暂停挂载范围调整 */
  let printing = false;
  /** 当前是否处于 print 媒体（matchMedia 跟踪） */
  let printMediaActive = false;
  /** afterprint 先到、print 媒体后退出时的待恢复标记 */
  let pendingExitRestore = false;
  /** 上一次已应用的挂载范围（滚动时用于抑制无用重排） */
  let lastMountRange = null;
  /** 自动化测试专用：临时强制挂载全部页 */
  let forceAllMounted = false;

  let printScrollTop = 0;
  let printScrollX = 0;
  let printScrollY = 0;

  /** 最近一次“跳到问题行”的行号，用于页面重新挂载后恢复标记 */
  let locatedLineIndex = null;

  let mountRafHandle = 0;

  function createPlaceholder(pageIndex) {
    const ph = document.createElement("div");
    ph.className = "page-placeholder";
    ph.dataset.pageIndex = String(pageIndex);

    const num = document.createElement("span");
    num.className = "page-placeholder-num";
    num.textContent = "第 " + (pageIndex + 1) + " 页";
    ph.appendChild(num);

    // 问题页即使尚未挂载，占位也提示这里有超限行，便于滚动时发现
    const hasIssue =
      lastResult &&
      lastResult.issues.some((issue) => issue.pageIndex === pageIndex);

    if (hasIssue) {
      ph.classList.add("is-invalid-placeholder");
      const warn = document.createElement("span");
      warn.className = "page-placeholder-warn";
      warn.textContent = "⚠ 本页有排不下的正文行";
      ph.appendChild(warn);
    }

    const hint = document.createElement("span");
    hint.className = "page-placeholder-hint";
    hint.textContent = "滚动到此页时显示正文与脚注";
    ph.appendChild(hint);

    return ph;
  }

  /** 用已排好的页界与视觉行，构建一张真实 A5 页（不测量） */
  function buildPageElement(page, pageIndex, lines) {
    const node = pageTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.pageIndex = String(pageIndex);

    const body = node.querySelector(".page-body");
    for (let li = page.start; li < page.end; li++) {
      body.appendChild(buildLineElement(lines[li], li));
    }

    renderFootnotes(node.querySelector(".page-footnotes"), page.refOrder);
    node.querySelector(".page-num").textContent = String(pageIndex + 1);

    if (page.invalidLine != null) {
      node.classList.add("is-invalid");
      const warn = document.createElement("div");
      warn.className = "page-warning";
      warn.textContent = "⚠ 这一行连同它引用的脚注，即使单独放在空白 A5 页也排不下；打印已停用。";
      node.insertBefore(warn, body);
      const bad = body.querySelector('[data-line-index="' + page.invalidLine + '"]');
      if (bad) bad.classList.add("line-bad");
    }

    return node;
  }

  function markPageLocatedLine(slot, pageIndex) {
    if (locatedLineIndex == null || !lastResult) return;
    const page = lastResult.pages[pageIndex];
    if (!page) return;
    if (locatedLineIndex < page.start || locatedLineIndex >= page.end) return;
    const el = slot.querySelector('[data-line-index="' + locatedLineIndex + '"]');
    if (el) el.classList.add("line-located");
  }

  function mountPage(pageIndex) {
    const slot = slotEls[pageIndex];
    if (!slot || mountedPages.has(pageIndex) || !lastResult) return;
    const page = lastResult.pages[pageIndex];
    if (!page) return;
    slot.replaceChildren(buildPageElement(page, pageIndex, lastLines));
    slot.dataset.mounted = "1";
    mountedPages.add(pageIndex);
    markPageLocatedLine(slot, pageIndex);
  }

  function unmountPage(pageIndex) {
    const slot = slotEls[pageIndex];
    if (!slot || !mountedPages.has(pageIndex)) return;
    slot.replaceChildren(createPlaceholder(pageIndex));
    delete slot.dataset.mounted;
    mountedPages.delete(pageIndex);
  }

  /** 预览窗口内可见的页序号范围（按页槽几何判断） */
  function visiblePageRange() {
    if (slotEls.length === 0) return { first: -1, last: -1 };

    // “预览窗口内可见”：预览滚动区与浏览器视口的交集。
    // 桌面端 .preview-scroll 是滚动容器；窄屏堆叠时由整页滚动，
    // 取交集可避免把超出视口的部分也算作可见。
    const pane = previewScroll.getBoundingClientRect();
    const viewTop = 0;
    const viewBottom = window.innerHeight || document.documentElement.clientHeight;
    const top = Math.max(pane.top, viewTop);
    const bottom = Math.min(pane.bottom, viewBottom);

    let first = null;
    let last = null;

    // 页槽按页序排列，找到首页后即可向下一旦越过底边就停，
    // 不必对整稿每个页槽都取一次几何。
    for (let i = 0; i < slotEls.length; i++) {
      const r = slotEls[i].getBoundingClientRect();
      if (r.bottom > top && r.top < bottom) {
        if (first === null) first = i;
        last = i;
      } else if (first !== null && r.top >= bottom) {
        break;
      }
    }

    if (first === null) {
      // 视口恰好落在页间空隙/边界（或预览窗格完全不在视口内）：
      // 取离可见带最近的一页，避免整块空白。
      let best = 0;
      let bestDist = Infinity;
      slotEls.forEach((slot, i) => {
        const r = slot.getBoundingClientRect();
        const d = Math.min(
          Math.abs(r.top - bottom),
          Math.abs(r.bottom - top),
          Math.abs(r.top - top)
        );
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      first = best;
      last = best;
    }
    return { first, last };
  }

  /**
   * 依据当前滚动位置调整挂载范围：可见页 + 前后各至多一页。
   * 这是滚动 / 翻页 / 跳转时唯一会做的事，不含任何测量或试排。
   */
  function updateMountedPages() {
    if (printing || forceAllMounted) return;
    if (!lastResult || lastResult.pages.length === 0 || slotEls.length === 0) return;

    const { first, last } = visiblePageRange();
    if (first < 0) return;

    const from = Math.max(0, first - MOUNT_MARGIN_PAGES);
    const to = Math.min(lastResult.pages.length - 1, last + MOUNT_MARGIN_PAGES);

    // 翻页指示始终跟着可见页走，即使挂载范围没变
    updatePageNav();

    if (lastMountRange && lastMountRange.from === from && lastMountRange.to === to) {
      // 挂载范围未变化：保持现状，避免滚动时无谓地卸/挂
      return;
    }
    lastMountRange = { from, to };

    for (const i of Array.from(mountedPages)) {
      if (i < from || i > to) unmountPage(i);
    }
    for (let i = from; i <= to; i++) mountPage(i);

    emitMountDebug({ from, to, first, last });
  }

  function scheduleMountedUpdate() {
    if (mountRafHandle) return;
    mountRafHandle = window.requestAnimationFrame(() => {
      mountRafHandle = 0;
      updateMountedPages();
    });
  }

  function mountSnapshot() {
    return {
      mounted: Array.from(mountedPages).sort((a, b) => a - b),
      total: lastResult ? lastResult.pages.length : 0,
      printing,
      forceAllMounted,
    };
  }

  /** 翻页条：只按页槽位置滚动，复用已排好的页界 */
  function scrollToPage(pageIndex) {
    const slot = slotEls[pageIndex];
    if (!slot) return;
    slot.scrollIntoView({ behavior: "smooth", block: "center" });
    scheduleMountedUpdate();
  }

  /**
   * 当前页（用于翻页指示）：取覆盖预览窗口中心点的页；中心落在
   * 页间空隙时取最近的一页。最后一页即使无法顶到窗口顶部也能被
   * 正确识别。
   */
  function currentPageIndex() {
    if (!lastResult || lastResult.pages.length === 0 || slotEls.length === 0) return -1;
    const pane = previewScroll.getBoundingClientRect();
    const top = Math.max(pane.top, 0);
    const bottom = Math.min(pane.bottom, window.innerHeight || document.documentElement.clientHeight);
    const center = (top + bottom) / 2;

    // 页槽按页序自上而下排列，用二分找覆盖中心点的页，页面很多时
    // 也不必对每个页槽取 rect。
    let lo = 0;
    let hi = slotEls.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = slotEls[mid].getBoundingClientRect();
      if (center < r.top) hi = mid - 1;
      else if (center > r.bottom) lo = mid + 1;
      else return mid;
    }
    // 中心点落在页间空隙：lo 是空隙之后的第一页
    return Math.max(0, Math.min(slotEls.length - 1, lo));
  }

  function updatePageNav() {
    if (!lastResult || lastResult.pages.length === 0) {
      pageNav.hidden = true;
      return;
    }
    pageNav.hidden = false;
    const cur = currentPageIndex();
    pageIndicator.textContent =
      "第 " + (cur + 1) + " / " + lastResult.pages.length + " 页";
    prevPageBtn.disabled = cur <= 0;
    nextPageBtn.disabled = cur >= lastResult.pages.length - 1;
  }

  function emitMountDebug(extra) {
    const snapshot = Object.assign(mountSnapshot(), extra || {});
    window.__mountDebug = snapshot;
    document.dispatchEvent(new CustomEvent("preview:mount", { detail: snapshot }));
  }

  /** 建立页槽：整稿滚动范围立刻完整，但只挂载可见范围 */
  function renderPages(result) {
    pagesEl.replaceChildren();
    slotEls = [];
    mountedPages.clear();
    lastMountRange = null;
    forceAllMounted = false;
    pageNav.hidden = result.pages.length === 0;

    const frag = document.createDocumentFragment();
    result.pages.forEach((page, pageIndex) => {
      const slot = document.createElement("section");
      slot.className = "page-slot";
      slot.dataset.pageIndex = String(pageIndex);
      slot.setAttribute("aria-label", "第 " + (pageIndex + 1) + " 页（共 " + result.pages.length + " 页）");
      slot.appendChild(createPlaceholder(pageIndex));
      frag.appendChild(slot);
      slotEls.push(slot);
    });
    pagesEl.appendChild(frag);

    updateMountedPages();
  }

  /** 通过已排好的页界定位某一行所在的页（二分；不测量） */
  function pageIndexForLine(lineIndex) {
    const pages = lastResult ? lastResult.pages : [];
    if (pages.length === 0) return -1;
    let lo = 0;
    let hi = pages.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = pages[mid];
      if (lineIndex < p.start) hi = mid - 1;
      else if (lineIndex >= p.end) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  // ============================================================
  // 横向超限：整稿一次量完（不依赖预览是否挂载）
  // ============================================================

  /**
   * 把整稿的所有视觉行按真实页内 `white-space: nowrap` 规则排进
   * 测量台（与真实页同宽），逐行比较自然宽度与正文区宽度。
   * 返回整稿的横向超限行，供问题面板列出与打印停用判断。
   */
  function measureHorizontalIssues(lines) {
    if (lines.length === 0) return [];

    const frag = document.createDocumentFragment();
    const els = [];
    for (let i = 0; i < lines.length; i++) {
      const el = buildLineElement(lines[i], i);
      frag.appendChild(el);
      els.push(el);
    }
    measureBody.replaceChildren(frag);

    const bodyWidth = measureBody.clientWidth;
    const found = [];
    for (const el of els) {
      // .body-line 为 nowrap；块宽等于正文区宽，scrollWidth 即自然宽度
      if (el.scrollWidth > bodyWidth + OVERFLOW_TOLERANCE_PX) {
        found.push({
          type: "horizontal",
          lineIndex: Number(el.dataset.lineIndex),
          scrollWidth: el.scrollWidth,
          clientWidth: bodyWidth,
        });
      }
    }
    measureBody.replaceChildren();
    return found;
  }


  // ============================================================
  // 脚注输入框列表
  // ============================================================

  let renderedIdSignature = "";

  function renderNoteFields(ids) {
    const signature = ids.join("|");
    noteEmptyHint.hidden = ids.length !== 0;
    if (signature === renderedIdSignature) return;
    renderedIdSignature = signature;

    noteFieldsEl.replaceChildren();

    for (const id of ids) {
      const wrap = document.createElement("div");
      wrap.className = "note-field";
      wrap.dataset.id = id;

      const head = document.createElement("div");
      head.className = "note-field-head";
      const badge = document.createElement("span");
      badge.className = "note-badge";
      badge.textContent = id;
      head.appendChild(badge);

      const missing = document.createElement("span");
      missing.className = "note-missing-tag";
      missing.textContent = "尚未填写内容";
      missing.hidden = (state.notes[id] || "").trim() !== "";
      head.appendChild(missing);
      wrap.appendChild(head);

      const ta = document.createElement("textarea");
      ta.value = state.notes[id] || "";
      ta.rows = 2;
      ta.setAttribute("aria-label", "脚注 " + id + " 的内容");
      ta.placeholder = "填写编号 " + id + " 对应的脚注全文…";
      ta.addEventListener("input", () => {
        state.notes[id] = ta.value;
        wrap.classList.toggle("is-missing", ta.value.trim() === "");
        missing.hidden = ta.value.trim() !== "";
        scheduleRun();
        persist();
      });
      wrap.classList.toggle("is-missing", ta.value.trim() === "");

      wrap.appendChild(ta);
      noteFieldsEl.appendChild(wrap);
    }
  }

  // ============================================================
  // 问题面板 / 状态条
  // ============================================================

  function linePreviewText(idx) {
    const l = lastLines[idx];
    if (!l) return "";
    const t = (l.text || "").trim();
    return t.length > 80 ? t.slice(0, 80) + "…" : t;
  }

  function renderIssues(result, horizontal, missingIds) {
    issuesList.replaceChildren();
    const totalBlocking = result.issues.length + horizontal.length;

    if (totalBlocking === 0 && missingIds.length === 0) {
      issuesCard.hidden = true;
      return;
    }
    issuesCard.hidden = false;

    for (const issue of result.issues) {
      const box = document.createElement("div");
      box.className = "issue-item";
      const ids = issue.refIds.length ? "（脚注 " + issue.refIds.map((x) => "[" + x + "]").join("、") + "）" : "";
      box.appendChild(
        document.createTextNode(
          "第 " + (issue.lineIndex + 1) + " 个正文整行连同其脚注" + ids +
          "，即使单独放在空白 A5 页也排不下。请调小正文字号，或缩短对应脚注。"
        )
      );
      const preview = document.createElement("span");
      preview.className = "issue-line-text";
      preview.textContent = linePreviewText(issue.lineIndex) || "（空白行）";
      box.appendChild(preview);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "在预览中标出 →";
      btn.addEventListener("click", () => locateLine(issue.lineIndex));
      box.appendChild(document.createElement("br"));
      box.appendChild(btn);
      issuesList.appendChild(box);
    }

    for (const h of horizontal) {
      const box = document.createElement("div");
      box.className = "issue-item";
      box.appendChild(
        document.createTextNode(
          "第 " + (h.lineIndex + 1) + " 个正文整行横向超宽（含不可断行的过长单词或网址），" +
          "宽度 " + h.scrollWidth + "px 超过正文区 " + h.clientWidth + "px；打印已停用。"
        )
      );
      const preview = document.createElement("span");
      preview.className = "issue-line-text";
      preview.textContent = linePreviewText(h.lineIndex) || "（空白行）";
      box.appendChild(preview);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "在预览中标出 →";
      btn.addEventListener("click", () => locateLine(h.lineIndex));
      box.appendChild(document.createElement("br"));
      box.appendChild(btn);
      issuesList.appendChild(box);
    }

    for (const id of missingIds) {
      const w = document.createElement("div");
      w.className = "warn-item";
      w.textContent = "脚注 [" + id + "] 已在正文引用，但还没有填写内容；预览与打印中会显示“未填写”提示。";
      issuesList.appendChild(w);
    }
  }

  function clearLocatedMark() {
    if (locatedLineIndex == null) return;
    const oldPage = pageIndexForLine(locatedLineIndex);
    if (oldPage >= 0 && slotEls[oldPage]) {
      const oldEl = slotEls[oldPage].querySelector(
        '[data-line-index="' + locatedLineIndex + '"]'
      );
      if (oldEl) oldEl.classList.remove("line-located");
    }
  }

  function locateLine(lineIndex) {
    const pageIndex = pageIndexForLine(lineIndex);
    if (pageIndex < 0) return;

    clearLocatedMark();

    // 只记录目标行号；页面即使尚未挂载，也会在滚动到位后挂载并带上标记
    locatedLineIndex = lineIndex;

    const slot = slotEls[pageIndex];
    if (!slot) return;

    // 先按页槽几何滚到该页（页槽尺寸与 A5 相同，未挂载也能准确定位）
    slot.scrollIntoView({ behavior: "smooth", block: "center" });
    mountPage(pageIndex);
    // 直接挂载后，实际挂载集合与上次范围不一致，强制下次滚动重新核对
    lastMountRange = null;

    const el = slot.querySelector('[data-line-index="' + lineIndex + '"]');
    if (!el) return;
    el.classList.add("line-located");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.animate(
      [{ boxShadow: "0 0 0 0 rgba(192,57,43,0.7)" }, { boxShadow: "0 0 0 6px rgba(192,57,43,0)" }],
      { duration: 900, iterations: 2 }
    );
    // 不在这里立即重算挂载范围：平滑滚动尚未结束时按旧位置计算会把
    // 目标页卸掉。滚动过程中 .preview-scroll 的 scroll 事件会持续校正。
  }

  function renderStatus(result, horizontal, missingIds) {
    const pageCount = result.pages.length;
    const blocking = result.issues.length + horizontal.length;
    const blocked = blocking > 0 || pageCount === 0;

    printBtn.disabled = blocked;
    // 让 Ctrl/Cmd+P 与浏览器菜单打印也只能得到“已停用”说明页
    document.body.classList.toggle("print-blocked", blocking > 0);

    // 横向 / 纵向超限都停用打印；无正文时同样不可打印
    document.body.classList.toggle("has-horizontal-issue", horizontal.length > 0);
    printBtn.disabled = blocked;
    if (printBtn.disabled) printBtn.title = pageCount === 0
      ? "没有可打印的正文"
      : "讲义中存在超限行，打印已停用";
    else printBtn.title = "打印整份讲义（预览只挂载可见页，打印时会输出全部页）";

    statusPill.classList.remove("is-error", "is-ok");
    if (pageCount === 0) {
      statusPill.textContent = "没有可排版的正文";
      return;
    }
    if (blocking > 0) {
      statusPill.classList.add("is-error");
      statusPill.textContent =
        "共 " + pageCount + " 页 · " + blocking + " 行排不下，打印已停用";
      return;
    }
    statusPill.classList.add("is-ok");
    statusPill.textContent =
      "共 " + pageCount + " 页 · " + lastLines.length + " 个整行" +
      (missingIds.length ? " · " + missingIds.length + " 条脚注未填" : " · 可打印");
  }

  // ============================================================
  // 主流程
  // ============================================================

  function runNow() {
    window.clearTimeout(runHandle);

    const ids = extractIds(state.text);
    renderNoteFields(ids);

    const hasText = state.text.trim() !== "";
    previewEmpty.hidden = hasText;
    pagesEl.hidden = !hasText;

    if (!hasText) {
      lastLines = [];
      lastResult = { pages: [], issues: [], a5Px: a5HeightPx() };
      lastHorizontalIssues = [];
      slotEls = [];
      mountedPages.clear();
      locatedLineIndex = null;
      pagesEl.replaceChildren();
      issuesCard.hidden = true;
      printBtn.disabled = true;
      pageNav.hidden = true;
      document.body.classList.remove("print-blocked", "has-horizontal-issue");
      statusPill.classList.remove("is-ok", "is-error");
      statusPill.textContent = "请输入讲义内容";
      emitMountDebug();
      emitDebug();
      return;
    }

    // 1) 真实换行测量
    const lines = measureLines(state.text);
    lastLines = lines;

    // 2) 贪心分页（测量台试排）
    const result = paginate(lines);
    lastResult = result;

    // 3) 整稿横向超限检查（整稿测量一次，不依赖预览挂载）
    lastHorizontalIssues = measureHorizontalIssues(lines);

    // 4) 建页槽 + 挂载可见范围（沿用第 2 步的页界，不再测量/试排）
    locatedLineIndex = null;
    renderPages(result);

    const missingIds = ids.filter((id) => (state.notes[id] || "").trim() === "");
    renderIssues(result, lastHorizontalIssues, missingIds);
    renderStatus(result, lastHorizontalIssues, missingIds);

    emitDebug({ ids, missingIds });
  }

  function scheduleRun() {
    window.clearTimeout(runHandle);
    runHandle = window.setTimeout(() => {
      try {
        runNow();
      } catch (err) {
        console.error("分页失败：", err);
        statusPill.classList.remove("is-ok");
        statusPill.classList.add("is-error");
        statusPill.textContent = "分页脚本出错：" + err.message;
      }
    }, 120);
  }

  function emitDebug(extra) {
    const debug = {
      ranAt: new Date().toISOString(),
      lineCount: lastLines.length,
      pageCount: lastResult ? lastResult.pages.length : 0,
      a5HeightPx: lastResult ? Math.round(lastResult.a5Px * 100) / 100 : null,
      verticalIssues: lastResult ? lastResult.issues : [],
      horizontalIssues: lastHorizontalIssues,
      measureCount,
      trialCount,
      pages: lastResult
        ? lastResult.pages.map((p, i) => ({
            page: i + 1,
            startLine: p.start + 1,
            endLine: p.end,
            lineCount: p.end - p.start,
            footnoteIds: p.refOrder.slice(),
            invalidLine: p.invalidLine != null ? p.invalidLine + 1 : null,
            acceptedHeightPx: p.acceptedHeightPx != null ? Math.round(p.acceptedHeightPx * 100) / 100 : null,
            rejectHeightPx: p.rejectHeightPx != null ? Math.round(p.rejectHeightPx * 100) / 100 : null,
          }))
        : [],
      ...(extra || {}),
    };
    window.__paginationDebug = debug;
    document.dispatchEvent(new CustomEvent("pagination:done", { detail: debug }));
  }

  // ============================================================
  // 控件事件
  // ============================================================

  sourceInput.addEventListener("input", () => {
    state.text = sourceInput.value;
    scheduleRun();
    persist();
  });

  fontSizeInput.addEventListener("input", () => {
    const size = Number(fontSizeInput.value);
    state.fontSizePt = size;
    fontSizeValue.textContent = size + " pt";
    document.documentElement.style.setProperty("--body-size", size + "pt");
    updateChips(size);
    scheduleRun();
    persist();
  });

  function updateChips(size) {
    document.querySelectorAll(".chip[data-size]").forEach((chip) => {
      chip.classList.toggle("is-active", Number(chip.dataset.size) === size);
    });
  }

  document.querySelectorAll(".chip[data-size]").forEach((chip) => {
    chip.addEventListener("click", () => {
      fontSizeInput.value = chip.dataset.size;
      fontSizeInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });

  repaginateBtn.addEventListener("click", () => runNow());

  prevPageBtn.addEventListener("click", () => {
    const cur = currentPageIndex();
    if (cur > 0) scrollToPage(cur - 1);
  });
  nextPageBtn.addEventListener("click", () => {
    const cur = currentPageIndex();
    if (lastResult && cur >= 0 && cur < lastResult.pages.length - 1) scrollToPage(cur + 1);
  });

  // ============================================================
  // 打印：先把整份讲义挂载好，打印结束/取消后回到原滚动位置，
  // 恢复“只挂载可见范围”。打印页界与顺序直接复用预览分页结果。
  // ============================================================

  const previewScroller = previewScroll; // 预览纸面的滚动容器

  /**
   * 最近一次“屏幕态”的滚动位置。
   * print 媒体生效后浏览器会重排页面，预览容器可能被就地归零；
   * 那次归零不是用户操作，不能拿来当“打印前的滚动位置”。因此在
   * 屏幕态持续记录，打印开始时直接取这个记录，而不是当场读 scrollTop。
   */
  let lastScreenScroll = { paneLeft: 0, paneTop: 0, winX: 0, winY: 0 };

  function captureScroll() {
    const scroller = previewScroller;
    const docEl = document.scrollingElement || document.documentElement;
    return {
      paneLeft: scroller.scrollLeft,
      paneTop: scroller.scrollTop,
      winX: window.scrollX || docEl.scrollLeft || 0,
      winY: window.scrollY || docEl.scrollTop || 0,
    };
  }

  function rememberScreenScroll() {
    if (printing) return;
    if (printMediaActive) return;
    // print 媒体下 .preview-scroll 改为 overflow:visible，滚动范围消失，
    // 浏览器会把 scrollTop 归零。这种“不可滚动”状态下的读数不是
    // 用户位置，跳过不记。
    const scrollable =
      previewScroller.scrollHeight > previewScroller.clientHeight + 1;
    if (!scrollable) return;
    lastScreenScroll = captureScroll();
  }

  function mountAllPagesForPrint() {
    if (!lastResult) return;
    for (let i = 0; i < lastResult.pages.length; i++) mountPage(i);
    if (locatedLineIndex != null) {
      const pi = pageIndexForLine(locatedLineIndex);
      if (pi >= 0) markPageLocatedLine(slotEls[pi], pi);
    }
    // 全量挂载后，“上次范围”不再代表实际状态；打印结束必须重新计算
    lastMountRange = null;
    emitMountDebug({ reason: "print" });
  }

  function beginPrint() {
    if (printBtn.disabled || !lastResult || lastResult.pages.length === 0) return;
    window.print();
  }

  /**
   * 任何进入打印的路径（按钮 / Ctrl+P / 浏览器菜单 / CDP 导出 PDF）
   * 都要先保证整份讲义已挂载：
   *  - beforeprint：浏览器打印对话框会触发，用它记录原滚动位置；
   *  - matchMedia('print')：连 beforeprint 都不触发的导出路径也能兜底；
   * 阻断时无需挂载（打印样式只会输出“已停用”说明页）。
   */
  function enterPrintMode(reason) {
    if (printing) return;
    if (document.body.classList.contains("print-blocked")) return;
    if (!lastResult || lastResult.pages.length === 0) return;

    // 打印前的滚动位置：优先用屏幕态持续记录的值；它比当场读
    // scrollTop 更可靠（print 媒体可能已经把滚动容器就地归零）。
    const live = captureScroll();
    const pos =
      live.paneTop > 0 || lastScreenScroll.paneTop === 0 ? live : lastScreenScroll;
    printing = true;
    printScrollTop = pos.paneTop;
    printScrollX = pos.paneLeft;
    printScrollY = live.winY > 0 || lastScreenScroll.winY === 0 ? live.winY : lastScreenScroll.winY;

    mountAllPagesForPrint();
    document.body.classList.add("is-printing");
    emitMountDebug({ reason: reason || "print-begin" });
  }

  function exitPrintMode(reason) {
    if (!printing) return;
    printing = false;
    document.body.classList.remove("is-printing");
    emitMountDebug({ reason: reason || "print-end" });

    // 回到打印前的滚动位置；再按可见范围卸载远页
    previewScroller.scrollLeft = printScrollX;
    previewScroller.scrollTop = printScrollTop;
    window.scrollTo(0, printScrollY);

    // 若此刻仍处于 print 媒体（afterprint 早于媒体切回），先保持
    // 全量挂载，等媒体切回屏幕时再卸载，避免打印输出被截断。
    if (printMediaActive) {
      pendingExitRestore = true;
      return;
    }
    restoreVisibleMounts(reason);
  }

  function restoreVisibleMounts(reason) {
    pendingExitRestore = false;
    lastMountRange = null;
    updateMountedPages();
    emitMountDebug({ reason: reason || "print-restored" });
  }

  window.addEventListener("beforeprint", () => enterPrintMode("print-begin"));
  window.addEventListener("afterprint", () => exitPrintMode("print-end"));

  const printMedia = window.matchMedia ? window.matchMedia("print") : null;
  printMediaActive = printMedia ? printMedia.matches : false;

  if (printMedia) {
    const onPrintMediaChange = (e) => {
      printMediaActive = e.matches;
      if (e.matches) {
        enterPrintMode("print-media");
      } else if (pendingExitRestore || printing) {
        exitPrintMode("screen-media");
      }
    };
    if (printMedia.addEventListener) printMedia.addEventListener("change", onPrintMediaChange);
    else if (printMedia.addListener) printMedia.addListener(onPrintMediaChange);
    if (printMedia.matches) enterPrintMode("print-media-initial");
  }

  printBtn.addEventListener("click", beginPrint);

  // 阻断状态下拦截 Ctrl/Cmd+P（浏览器菜单打印由 print-blocked 样式兜底）
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "p" || e.key === "P")) {
      if (document.body.classList.contains("print-blocked")) {
        e.preventDefault();
        statusPill.classList.add("is-error");
        statusPill.textContent = "存在排不下的超限行，打印已停用；请先调小字号或缩短脚注";
      }
    }
  });

  loadSampleBtn.addEventListener("click", () => {
    state.text = SAMPLE_TEXT;
    state.notes = Object.assign({}, SAMPLE_NOTES);
    sourceInput.value = state.text;
    renderedIdSignature = ""; // 强制重建脚注输入框
    runNow();
    persist();
  });

  clearBtn.addEventListener("click", () => {
    state.text = "";
    sourceInput.value = "";
    scheduleRun();
    persist();
    sourceInput.focus();
  });

  // 预览滚动：只调整挂载范围，不重新测量 / 不重新分页
  previewScroll.addEventListener(
    "scroll",
    () => {
      rememberScreenScroll();
      scheduleMountedUpdate();
    },
    { passive: true }
  );
  window.addEventListener(
    "scroll",
    () => {
      rememberScreenScroll();
      scheduleMountedUpdate();
    },
    { passive: true }
  );
  window.addEventListener("resize", () => {
    rememberScreenScroll();
    scheduleMountedUpdate();
  });

  // 预览区尺寸变化（响应式堆叠、窗口缩放）也会改变可见页数
  if (window.ResizeObserver) {
    new ResizeObserver(() => scheduleMountedUpdate()).observe(previewScroll);
  }

  // 屏幕阅读器 / 键盘跳转可能用 anchor，同样在滚动后校正挂载范围
  window.addEventListener("hashchange", () => window.setTimeout(scheduleMountedUpdate, 0));

  // 字体晚到（如系统字体异步加载）后重排一次
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleRun());
  }
  window.addEventListener("load", () => scheduleRun());

  // ============================================================
  // 启动
  // ============================================================

  loadPersisted();
  sourceInput.value = state.text;
  fontSizeInput.value = String(state.fontSizePt);
  fontSizeValue.textContent = state.fontSizePt + " pt";
  document.documentElement.style.setProperty("--body-size", state.fontSizePt + "pt");
  updateChips(state.fontSizePt);

  // 暴露给自动化测试 / 控制台
  window.__paginateApp = {
    runNow,
    scheduleRun,
    state,
    getLastResult: () => lastResult,
    getLines: () => lastLines,
    // 预览挂载状态（按可见范围挂载）
    getMountDebug: () => mountSnapshot(),
    updateMountedPages,
    // 调试/自动化：强制全量挂载（例如核对整稿 DOM 结构），
    // 传入 false 恢复按可见范围挂载。
    setForceAllMounted: (on) => {
      forceAllMounted = Boolean(on);
      if (forceAllMounted) {
        mountAllPagesForPrint();
        emitMountDebug({ reason: "force-all" });
      } else {
        scheduleMountedUpdate();
      }
    },
    locateLine,
    pageIndexForLine,
    getScroll: () => captureScroll(),
    getCounters: () => ({ measureCount, trialCount }),
  };

  runNow();
})();
