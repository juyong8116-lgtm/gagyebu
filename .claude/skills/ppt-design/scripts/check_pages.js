#!/usr/bin/env node
/*
 * 페이지 규격 검사기 — 이 스킬의 템플릿으로 만든 HTML을 검사한다.
 *
 *   node check_pages.js <file.html> [--out <dir>] [--pdf <file.pdf>]
 *
 * 검사 항목
 *   1. 모든 .page 의 크기가 같고 규격(16:9 1280×720 / A4 210×297mm)에 맞는가
 *   2. 페이지 밖으로 나간 요소가 없는가 (.bleed 안의 장식은 제외)
 *   3. 상자 안에서 잘린 글자가 없는가
 *   4. 최소 글자 크기(PPT 16px, 보고서 8pt) 아래의 글자가 없는가
 *      글자와 배경의 명도 대비가 충분한가 (본문 4.5:1, 큰 글자 3:1)
 *   5. 휴대폰 너비(390px)에서 가로 스크롤이 생기지 않는가
 *   6. (--pdf) 인쇄했을 때 PDF 쪽수가 페이지 수와 같은가
 * --out 을 주면 페이지마다 page-01.png … 스크린샷을 저장한다.
 * 문제가 있으면 목록을 출력하고 종료 코드 1로 끝난다.
 */
const path = require("path");
const fs = require("fs");
let chromium;
try { ({ chromium } = require("playwright")); }
catch { console.error("playwright 가 필요합니다: npm install playwright"); process.exit(2); }

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i > -1 ? args[i + 1] : null; };
const file = args.find((a, i) => !a.startsWith("--") && !["--out", "--pdf"].includes(args[i - 1]));
if (!file) { console.error("사용법: node check_pages.js <file.html> [--out dir] [--pdf out.pdf]"); process.exit(2); }
const url = "file://" + path.resolve(file);
const outDir = opt("--out");
const pdfPath = opt("--pdf");

(async () => {
  const browser = await chromium.launch();
  const issues = [];

  // ---- 데스크톱 너비에서 배율 1로 검사 ----
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(url);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.evaluate(() => document.querySelector(".deck").style.setProperty("--scale", "1"));

  const r = await page.evaluate(() => {
    const out = { pages: [], issues: [] };
    const pages = [...document.querySelectorAll(".page")];
    const rgba = (c) => { const m = c.match(/[\d.]+/g); return m ? m.map(Number).concat([1]).slice(0, 4) : [0, 0, 0, 0]; };
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0.5) return c; } return [255, 255, 255, 1]; };
    const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    pages.forEach((p, i) => {
      const n = i + 1;
      const w = p.offsetWidth, h = p.offsetHeight;
      out.pages.push([w, h]);
      const isSlide = w > h;
      const minPx = isSlide ? 16 : 8 * 96 / 72; // PPT 16px, 보고서 8pt
      const pr = p.getBoundingClientRect();
      const tol = 1;
      const reported = new Set();
      const maxOver = {}; const examples = [];
      for (const el of p.querySelectorAll("*")) {
        if (el.closest(".bleed")) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const er = el.getBoundingClientRect();
        if (er.width === 0 && er.height === 0) continue;
        const label = el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "");
        const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 30);
        const over = { 위: pr.top - er.top, 아래: er.bottom - pr.bottom, 왼쪽: pr.left - er.left, 오른쪽: er.right - pr.right };
        const dirs = Object.entries(over).filter(([, v]) => v > tol);
        if (dirs.length && ![...reported].some((a) => a.contains(el))) {
          reported.add(el);
          dirs.forEach(([k, v]) => { maxOver[k] = Math.max(maxOver[k] || 0, Math.round(v)); });
          if (examples.length < 3) examples.push(`<${label}> "${text}"`);
        }
        const ownText = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
        if (ownText) {
          const fs = parseFloat(cs.fontSize);
          if (fs < minPx - 0.1) out.issues.push(`p${n}: 글자가 최소 크기보다 작음 <${label}> ${fs.toFixed(1)}px (최소 ${minPx.toFixed(1)}px) "${text}"`);
          const fg = rgba(cs.color), cr = contrast(fg, bgOf(el)) ;
          const need = fs >= 24 || (fs >= 18.6 && parseInt(cs.fontWeight) >= 700) ? 3 : 4.5;
          if (fg[3] * parseFloat(cs.opacity) > 0.3 && cr < need)
            out.issues.push(`p${n}: 글자와 배경의 대비가 낮음 <${label}> ${cr.toFixed(1)}:1 (최소 ${need}:1) "${text}"`);
        }
        if (cs.overflow !== "visible" && el !== p && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) && (el.textContent || "").trim()) {
          out.issues.push(`p${n}: 상자 안에서 내용이 잘림 <${label}> "${text}"`);
        }
      }
      if (reported.size) {
        const how = Object.entries(maxOver).map(([k, v]) => `${k}로 ${v}px`).join(", ");
        out.issues.push(`p${n}: 내용이 페이지 밖으로 넘침 — ${how}, 요소 ${reported.size}개 (예: ${examples.join(", ")}). 페이지를 나눌 것`);
      }
    });
    return out;
  });
  issues.push(...r.issues);

  // ---- 규격 ----
  if (r.pages.length === 0) issues.push("페이지(.page)가 하나도 없음");
  const [w0, h0] = r.pages[0] || [0, 0];
  const spec = w0 > h0 ? { name: "PPT 16:9", w: 1280, h: 720 } : { name: "보고서 A4", w: 210 * 96 / 25.4, h: 297 * 96 / 25.4 };
  r.pages.forEach(([w, h], i) => {
    if (Math.abs(w - spec.w) > 1 || Math.abs(h - spec.h) > 1)
      issues.push(`p${i + 1}: 크기 ${w}×${h}px 가 ${spec.name} 규격(${Math.round(spec.w)}×${Math.round(spec.h)}px)과 다름`);
  });

  // ---- 스크린샷 ----
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const els = await page.$$(".page");
    for (let i = 0; i < els.length; i++) {
      await els[i].screenshot({ path: path.join(outDir, `page-${String(i + 1).padStart(2, "0")}.png`) });
    }
  }

  // ---- 휴대폰 너비 ----
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await mobile.goto(url);
  const sw = await mobile.evaluate(() => document.documentElement.scrollWidth);
  if (sw > 391) issues.push(`휴대폰 너비(390px)에서 가로 스크롤 발생 (문서 너비 ${sw}px)`);

  // ---- PDF ----
  if (pdfPath) {
    const pp = await browser.newPage();
    await pp.goto(url);
    await pp.emulateMedia({ media: "print" });
    await pp.pdf({ path: pdfPath, preferCSSPageSize: true, printBackground: true });
    const raw = fs.readFileSync(pdfPath, "latin1");
    const count = (raw.match(/\/Type\s*\/Page(?!s)/g) || []).length;
    if (count !== r.pages.length) issues.push(`PDF 쪽수 ${count} ≠ 페이지 수 ${r.pages.length} (인쇄 시 페이지가 나뉘거나 합쳐짐)`);
  }

  await browser.close();
  console.log(`${spec.name} · ${r.pages.length}페이지`);
  if (issues.length) {
    console.log(`문제 ${issues.length}건:`);
    issues.forEach((s) => console.log("  - " + s));
    process.exit(1);
  }
  console.log("문제 없음");
})();
