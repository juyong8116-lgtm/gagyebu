#!/usr/bin/env node
/*
 * 페이지 규격 검사기 — 이 스킬의 템플릿으로 만든 HTML을 검사한다.
 *
 *   node check_pages.js <file.html> [--out <dir>] [--pdf <file.pdf>]
 *
 * 검사 항목
 *   1. 모든 .page 의 크기가 같고 규격(16:9 1280×720 / A4 210×297mm)에 맞는가
 *   2. 페이지 밖으로 나간 요소가 없는가 (.bleed 안의 장식은 제외)
 *   3. 상자 안에서 잘린 글자, 카드·상자 밖으로 나간 글자가 없는가
 *   4. 최소 글자 크기: 모든 글자 PPT 18px·보고서 9pt, 본문(p·li) PPT 24px·보고서 11pt
 *      글자와 배경의 명도 대비 (시인성 기준 WCAG AAA: 보통 7:1, 큰 글자 4.5:1)
 *   5. 휴대폰 너비(390px)에서 가로 스크롤이 생기지 않는가
 *   6. 배경 그림(.page-bg)이 있는 페이지는 글자 뒤 실제 화면 색을 찍어 대비를 다시 잰다
 *   7. 겹침: 글자끼리 겹치거나 SVG 선(line)이 글자를 가로지르지 않는가
 *   8. 등장 효과 규칙: PPT에만, 알려진 효과 이름, draw·ring 의 pathLength, transform 충돌, 2초 이내
 *   9. (--pdf) 인쇄했을 때 PDF 쪽수가 페이지 수와 같은가
 *  10. 언어: <html data-langs="ko en ja zh vi"> 의 언어마다 1–7 을 다시 검사하고,
 *      번역이 빠진 글자, 번역 안에 남은 한글, 번역 요소의 중첩, 지원하지 않는 언어 코드를 찾는다
 * 검사와 스크린샷은 '움직임 줄이기' 상태, 곧 등장 효과가 끝난 최종 모습으로 한다.
 * --out 을 주면 페이지마다 page-01.png …(한국어), page-01-en.png …(다른 언어) 스크린샷을 저장한다.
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
  // 움직임 줄이기 설정으로 열어 등장 효과가 끝난 최종 모습을 검사한다
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await page.goto(url);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  // 화면에 떠 있는 도구 상자(언어 선택·발표 버튼)는 페이지 스크린샷과 겹침 판정에서 뺀다
  await page.addStyleTag({ content: ".toolbar { display: none !important; }" });

  // ---- 언어: 번역 누락·중첩 검사 (한국어 상태에서) ----
  const SUPPORTED = ["ko", "en", "ja", "zh", "vi"];
  const langs = await page.evaluate(() => (document.documentElement.getAttribute("data-langs") || "ko").trim().split(/\s+/));
  langs.filter((l) => !SUPPORTED.includes(l)).forEach((l) => issues.push(`지원하지 않는 언어 코드 "${l}" (ko en ja zh vi 중에서 고를 것)`));
  if (langs[0] !== "ko") issues.push(`data-langs 는 기본 언어 ko 로 시작할 것 (지금: "${langs.join(" ")}")`);
  const others = langs.filter((l) => l !== "ko" && SUPPORTED.includes(l));
  if (others.length) {
    const tr = await page.evaluate((others) => {
      const out = [];
      const sel = others.map((l) => `[data-${l}]`).join(",");
      const t = document.querySelector("title");
      others.forEach((l) => { if (t && !t.hasAttribute(`data-${l}`)) out.push(`[${l}] 문서 제목 <title> 에 data-${l} 번역이 없음`); });
      document.querySelectorAll(".page").forEach((p, i) => {
        const miss = {}, n = i + 1;
        for (const el of p.querySelectorAll("*")) {
          if (el.closest(".page-bg, [translate=no]")) continue;
          const own = [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join("").trim();
          if (own && /\p{L}/u.test(own)) others.forEach((l) => { if (!el.closest(`[data-${l}]`)) (miss[l] = miss[l] || []).push(own.slice(0, 18)); });
          if (el.hasAttribute("aria-label") && !el.closest("[aria-hidden=true]") && /\p{L}/u.test(el.getAttribute("aria-label")))
            others.forEach((l) => { if (!el.hasAttribute(`data-label-${l}`)) (miss[l] = miss[l] || []).push("aria-label: " + el.getAttribute("aria-label").slice(0, 14)); });
          if (el.matches(sel) && el.querySelector(sel)) out.push(`p${n}: 번역 요소 안에 또 번역 요소가 있음 <${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 18)}" — 번역은 글자만 담은 가장 안쪽 요소에 달 것`);
          others.forEach((l) => {
            const v = el.getAttribute(`data-${l}`);
            if (v === null) return;
            if (!v.trim()) out.push(`[${l}] p${n}: 번역이 비어 있음 "${el.textContent.trim().slice(0, 18)}"`);
            else if (/[\uAC00-\uD7A3]/.test(v)) out.push(`[${l}] p${n}: 번역 안에 한글이 남아 있음 "${v.slice(0, 24)}"`);
          });
        }
        Object.entries(miss).forEach(([l, a]) => out.push(`[${l}] p${n}: 번역이 없는 글자 ${a.length}곳 (예: ${a.slice(0, 3).map((x) => `"${x}"`).join(", ")}) — data-${l} 를 달거나, 고유명사면 translate="no"`));
      });
      return out;
    }, others);
    issues.push(...tr);
  }

  let r0 = null;
  for (const lang of langs.filter((l) => SUPPORTED.includes(l))) {
  const tag = langs.length > 1 ? `[${lang}] ` : "";
  await page.evaluate((l) => { if (window.setLang) window.setLang(l); }, lang);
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
      p.scrollIntoView({ block: "start" }); // 화면 안에 두어야 겹침(맨 위 요소) 판정이 된다
      const w = p.offsetWidth, h = p.offsetHeight;
      out.pages.push([w, h]);
      const isSlide = w > h;
      const pt = 96 / 72;
      const minPx = isSlide ? 18 : 9 * pt;       // 모든 글자: PPT 18px, 보고서 9pt
      const minBody = isSlide ? 24 : 11 * pt;    // 본문(p, li): PPT 24px, 보고서 11pt
      const pr = p.getBoundingClientRect();
      const tol = 1;
      const reported = new Set();
      const maxOver = {}; const examples = [];
      const out_box = [];
      for (const el of p.querySelectorAll("*")) {
        if (el.closest(".bleed, .page-bg")) continue;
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
        const inSvg = el instanceof SVGElement;
        if (inSvg && el.tagName.toLowerCase() !== "svg" && el.ownerSVGElement && getComputedStyle(el.ownerSVGElement).overflow !== "visible") {
          const sr = el.ownerSVGElement.getBoundingClientRect();
          if (er.left < sr.left - tol || er.top < sr.top - tol || er.right > sr.right + tol || er.bottom > sr.bottom + tol)
            out.issues.push(`p${n}: SVG 그림 영역 밖으로 나가 잘림 <${label}> "${text}" — 좌표나 text-anchor 를 고칠 것`);
        }
        if (ownText && !inSvg) {
          // 글자가 자기를 감싼 상자(배경색이나 테두리가 있는 카드·상자) 밖으로 나가지 않는가
          let box = null;
          for (let a = el.parentElement; a && a !== p; a = a.parentElement) {
            const as = getComputedStyle(a);
            const bordered = ["Top", "Right", "Bottom", "Left"].some((k) => parseFloat(as[`border${k}Width`]) > 0 && as[`border${k}Style`] !== "none");
            if (rgba(as.backgroundColor)[3] > 0.1 || bordered) { box = a; break; }
          }
          if (box) {
            const rg = document.createRange(); rg.selectNodeContents(el);
            const tr = rg.getBoundingClientRect(), br = box.getBoundingClientRect();
            const out = Math.max(br.left - tr.left, tr.right - br.right, br.top - tr.top, tr.bottom - br.bottom);
            if (tr.width && out > 1) out_box.push(`p${n}: 글자가 상자 밖으로 ${Math.round(out)}px 나감 <${label}> "${text}" — 글자를 줄이지 말고 문구를 짧게 하거나 상자를 넓힐 것`);
          }
        }
        if (ownText) {
          let fs = parseFloat(cs.fontSize);
          if (inSvg && el.getScreenCTM) { const m = el.getScreenCTM(); if (m) fs *= Math.hypot(m.a, m.b); }
          if (fs < minPx - 0.1) out.issues.push(`p${n}: 글자가 최소 크기보다 작음 <${label}> ${fs.toFixed(1)}px (최소 ${minPx.toFixed(1)}px) "${text}"`);
          else if (["p", "li"].includes(el.tagName.toLowerCase()) && !el.closest(".caption, table, figcaption") && fs < minBody - 0.1)
            out.issues.push(`p${n}: 본문 글자가 작음 <${label}> ${fs.toFixed(1)}px (본문 최소 ${minBody.toFixed(1)}px, 짧은 설명은 .caption) "${text}"`);
          const bg = bgOf(el), c0 = rgba(cs.color), a = c0[3];
          const fg = [0, 1, 2].map((k) => a * c0[k] + (1 - a) * bg[k]).concat([1]); // 반투명 글자는 배경과 섞어 계산
          const cr = contrast(fg, bg);
          // 시인성 기준(WCAG AAA): 보통 글자 7:1, 큰 글자(24px 이상, 또는 18.66px 이상 굵게) 4.5:1
          const need = fs >= 24 || (fs >= 18.6 && parseInt(cs.fontWeight) >= 700) ? 4.5 : 7;
          if (!inSvg && a * parseFloat(cs.opacity) > 0.3 && cr < need)
            out.issues.push(`p${n}: 글자와 배경의 대비가 낮음 <${label}> ${cr.toFixed(1)}:1 (최소 ${need}:1) "${text}"`);
        }
        if (cs.overflow !== "visible" && el !== p && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) && (el.textContent || "").trim()) {
          out.issues.push(`p${n}: 상자 안에서 내용이 잘림 <${label}> "${text}"`);
        }
      }
      out.issues.push(...out_box.slice(0, 5));
      // ---- 겹침: 글자끼리, 또는 SVG 선이 글자를 가로지름 ----
      const boxes = [];
      for (const el of p.querySelectorAll("*")) {
        if (el.closest(".bleed, .page-bg")) continue;
        if (![...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) continue;
        const rects = el instanceof SVGElement ? [el.getBoundingClientRect()] : [...el.getClientRects()];
        rects.forEach((r) => r.width > 0 && r.height > 0 && boxes.push({ el, r }));
      }
      const hit = (a, b, pad) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > pad && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > pad;
      const said = new Set();
      const short = (el) => (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 20);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i], B = boxes[j];
        if (A.el === B.el || A.el.contains(B.el) || B.el.contains(A.el)) continue;
        if (!hit(A.r, B.r, 3)) continue;
        const key = [short(A.el), short(B.el)].join("|");
        if (said.has(key)) continue; said.add(key);
        out.issues.push(`p${n}: 글자끼리 겹침 "${short(A.el)}" ↔ "${short(B.el)}"`);
      }
      for (const ln of p.querySelectorAll("svg line")) {
        if (ln.closest(".bleed, .page-bg") || getComputedStyle(ln).stroke === "none") continue;
        const lr = ln.getBoundingClientRect();
        const thin = { left: lr.left - 1, right: lr.right + 1, top: lr.top - 1, bottom: lr.bottom + 1 };
        const svg = ln.ownerSVGElement;
        for (const b of boxes) {
          if (!(b.el instanceof SVGElement) || b.el.ownerSVGElement !== svg) continue;
          // 글자 상자의 위아래 20%는 여백으로 보고 가운데 부분만 본다
          const core = { left: b.r.left, right: b.r.right, top: b.r.top + b.r.height * 0.2, bottom: b.r.bottom - b.r.height * 0.2 };
          if (!hit(thin, core, 0.5)) continue;
          // 교차 지점에서 선 위에 칠해진 도형(원·사각형 등)이 있으면 선이 가려진 것이므로 통과
          const x = (Math.max(thin.left, core.left) + Math.min(thin.right, core.right)) / 2;
          const y = (Math.max(thin.top, core.top) + Math.min(thin.bottom, core.bottom)) / 2;
          const stack = document.elementsFromPoint(x, y);
          const li = stack.indexOf(ln);
          const covered = li > 0 && stack.slice(0, li).some((e) => e instanceof SVGGeometryElement && !(e instanceof SVGLineElement) && getComputedStyle(e).fill !== "none");
          if (!covered) out.issues.push(`p${n}: 선이 글자를 가로지름 "${short(b.el)}" — 라벨을 선 위나 아래로 옮길 것`);
        }
      }

      // ---- 등장 효과 규칙 ----
      const anims = [...p.querySelectorAll("[data-anim]")];
      const known = ["fade", "fade-up", "pop", "grow-x", "grow-y", "draw", "ring"];
      const sec = (v) => { v = (v || "").trim(); if (!v) return null; return v.endsWith("ms") ? parseFloat(v) / 1000 : parseFloat(v); };
      if (!isSlide && (anims.length || p.querySelector("[data-count]"))) out.issues.push(`p${n}: 보고서에는 등장 효과를 넣지 않음 (data-anim/data-count 제거)`);
      let longest = 0;
      anims.forEach((el) => {
        const kind = el.getAttribute("data-anim"), tag = el.tagName.toLowerCase();
        if (!known.includes(kind)) out.issues.push(`p${n}: 알 수 없는 효과 data-anim="${kind}" <${tag}>`);
        if (kind === "draw" && el.getAttribute("pathLength") !== "1") out.issues.push(`p${n}: draw 효과에는 pathLength="1" 이 필요함 <${tag}>`);
        if (kind === "ring" && el.getAttribute("pathLength") !== "100") out.issues.push(`p${n}: ring 효과에는 pathLength="100" 이 필요함 <${tag}>`);
        if ((kind === "draw" || kind === "ring") && getComputedStyle(el).vectorEffect === "non-scaling-stroke")
          out.issues.push(`p${n}: ${kind} 효과에 vector-effect="non-scaling-stroke" 를 쓰면 선이 점선처럼 끊김 — 빼거나, 곧은 선은 HTML 막대 + grow-x 로 바꿀 것 <${tag}>`);
        if (el instanceof SVGElement && el.hasAttribute("transform") && ["fade-up", "pop", "grow-x", "grow-y"].includes(kind))
          out.issues.push(`p${n}: <${tag} data-anim="${kind}"> 에 transform 속성이 있어 효과와 충돌함. 위치 이동은 바깥 <g> 로 옮길 것`);
        const st = getComputedStyle(el);
        const d = sec(st.getPropertyValue("--d")) || 0;
        const dur = sec(st.getPropertyValue("--dur")) ?? (kind === "draw" || kind === "ring" ? 0.9 : 0.7);
        longest = Math.max(longest, d + dur);
      });
      p.querySelectorAll("[data-count]").forEach((el) => {
        longest = Math.max(longest, parseFloat(el.dataset.delay || 0) + parseFloat(el.dataset.dur || 1));
      });
      if (longest > 2.0) out.issues.push(`p${n}: 등장 효과가 끝나기까지 ${longest.toFixed(1)}초 — 2초 이내로 줄일 것`);

      if (reported.size) {
        const how = Object.entries(maxOver).map(([k, v]) => `${k}로 ${v}px`).join(", ");
        out.issues.push(`p${n}: 내용이 페이지 밖으로 넘침 — ${how}, 요소 ${reported.size}개 (예: ${examples.join(", ")}). 페이지를 나눌 것`);
      }
    });
    return out;
  });
  issues.push(...r.issues.map((x) => tag + x));
  r0 = r0 || r;

  // ---- 배경 그림이 있는 페이지: 글자 뒤 실제 화면 색으로 대비 측정 ----
  const bgPages = await page.evaluate(() => [...document.querySelectorAll(".page")].map((p, i) => (p.querySelector(".page-bg") ? i : -1)).filter((i) => i >= 0));
  if (bgPages.length) {
    await page.evaluate(() => {
      if (document.getElementById("__hide_text")) return;
      const st = document.createElement("style"); st.id = "__hide_text"; st.disabled = true;
      st.textContent = ".page *:not(.page-bg):not(.page-bg *) { color: transparent !important; -webkit-text-fill-color: transparent !important; } .page text:not(.page-bg *) { fill: transparent !important; }";
      document.head.appendChild(st); st.sheet.disabled = true;
    });
  }
  const pageEls = await page.$$(".page");
  for (const i of bgPages) {
    // 글자만 투명하게 해서 배경을 찍는다
    await page.evaluate(() => { document.getElementById("__hide_text").sheet.disabled = false; });
    const b64 = (await pageEls[i].screenshot()).toString("base64");
    await page.evaluate(() => { document.getElementById("__hide_text").sheet.disabled = true; });
    const found = await page.evaluate(async ({ i, b64 }) => {
      const p = document.querySelectorAll(".page")[i], pr = p.getBoundingClientRect();
      const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
      const cv = document.createElement("canvas"); cv.width = img.width; cv.height = img.height;
      const cx = cv.getContext("2d"); cx.drawImage(img, 0, 0);
      const k = img.width / pr.width;
      const rgba = (c) => { const m = c.match(/[\d.]+/g); return m ? m.map(Number).concat([1]).slice(0, 4) : [0, 0, 0, 0]; };
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const out = [];
      for (const el of p.querySelectorAll("*")) {
        if (el.closest(".page-bg") || el.closest(".bleed, .page-bg")) continue;
        if (![...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
        const cs = getComputedStyle(el); if (cs.visibility === "hidden") continue;
        const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        const svg = el instanceof SVGElement;
        let fs = parseFloat(cs.fontSize);
        if (svg && el.getScreenCTM) { const m = el.getScreenCTM(); if (m) fs *= Math.hypot(m.a, m.b); }
        const need = fs >= 24 || (fs >= 18.6 && parseInt(cs.fontWeight) >= 700) ? 4.5 : 7;
        const c0 = rgba(svg ? cs.fill : cs.color);
        let worst = Infinity;
        for (let gx = 0; gx < 8; gx++) for (let gy = 0; gy < 3; gy++) {
          const x = Math.round(((r.left - pr.left) + r.width * (gx + 0.5) / 8) * k), y = Math.round(((r.top - pr.top) + r.height * (gy + 0.5) / 3) * k);
          if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) continue;
          const d = cx.getImageData(x, y, 1, 1).data, bg = [d[0], d[1], d[2]];
          const fg = [0, 1, 2].map((j) => c0[3] * c0[j] + (1 - c0[3]) * bg[j]);
          worst = Math.min(worst, contrast(fg, bg));
        }
        if (worst < need) out.push(`p${i + 1}: 배경 그림 위 글자의 대비가 낮음 "${(el.textContent || "").trim().slice(0, 20)}" ${worst.toFixed(1)}:1 (최소 ${need}:1) — 배경 그림을 더 옅게(--bg-opacity) 하거나 글자 뒤에 단색 상자를 깔 것`);
      }
      return out;
    }, { i, b64 });
    issues.push(...found.map((x) => tag + x));
  }

  // ---- 스크린샷 ----
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const els = await page.$$(".page");
    for (let i = 0; i < els.length; i++) {
      await els[i].screenshot({ path: path.join(outDir, `page-${String(i + 1).padStart(2, "0")}${lang === "ko" ? "" : "-" + lang}.png`) });
    }
  }
  }
  const r = r0;
  await page.evaluate(() => window.setLang && window.setLang("ko"));

  // ---- 규격 ----
  if (r.pages.length === 0) issues.push("페이지(.page)가 하나도 없음");
  const [w0, h0] = r.pages[0] || [0, 0];
  const spec = w0 > h0 ? { name: "PPT 16:9", w: 1280, h: 720 } : { name: "보고서 A4", w: 210 * 96 / 25.4, h: 297 * 96 / 25.4 };
  r.pages.forEach(([w, h], i) => {
    if (Math.abs(w - spec.w) > 1 || Math.abs(h - spec.h) > 1)
      issues.push(`p${i + 1}: 크기 ${w}×${h}px 가 ${spec.name} 규격(${Math.round(spec.w)}×${Math.round(spec.h)}px)과 다름`);
  });

  // ---- 휴대폰 너비 ----
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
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
  console.log(`${spec.name} · ${r.pages.length}페이지 · 언어 ${langs.join(" ")}`);
  if (issues.length) {
    console.log(`문제 ${issues.length}건:`);
    issues.forEach((s) => console.log("  - " + s));
    process.exit(1);
  }
  console.log("문제 없음");
})();
